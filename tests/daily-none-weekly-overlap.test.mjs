import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const [app, bodySource, html, serviceWorker] = await Promise.all([
  readFile(new URL('../app.js', import.meta.url), 'utf8'),
  readFile(new URL('../body-checkin.js', import.meta.url), 'utf8'),
  readFile(new URL('../index.html', import.meta.url), 'utf8'),
  readFile(new URL('../sw.js', import.meta.url), 'utf8')
]);

const bodyContext = {};
vm.runInNewContext(bodySource, bodyContext);
const body = bodyContext.DailyBodyCheckin;

function extract(from, until) {
  const start = app.indexOf(from), end = app.indexOf(until, start + from.length);
  assert.ok(start >= 0 && end > start, 'missing source section: ' + from);
  return app.slice(start, end);
}

function openDailyEditor({ weeklyAreas = [], todayBody = null, language = 'zh' } = {}) {
  const weekly = weeklyAreas.length
    ? body.normalize({ bodyAreas:weeklyAreas, persistent:true, duration:'ongoing' })
    : null;
  const elements = new Map();
  function getElement(id) {
    if (!elements.has(id)) {
      elements.set(id, {
        value:'',checked:false,textContent:'',open:false,wasOpened:false,
        hidden:false, classList:{toggle(className, enabled) {
          if (className === 'hidden') elements.get(id).hidden = !!enabled;
        }},
        showModal() { elements.get(id).wasOpened=true; }
      });
    }
    return elements.get(id);
  }
  const selected=[];
  const state={
    assessment:{
      pains:weekly?.pains || [],
      persistentBodyStatus:weekly
    }
  };
  const context={
    window:{},state,
    DailyBodyCheckin:body,
    document:{
      getElementById:getElement,
      querySelectorAll:()=>[],
      querySelector:()=>({open:false})
    },
    torontoDate:()=> '2026-12-02',
    dailyEnergyForDate:()=>3,
    dailyBodyForDate:()=>todayBody,
    renderBodyAreaChoices:(id,inputName,areas)=>{
      selected.push({id,inputName,areas:[...areas]});
    },
    updateDailyCheckinFields:()=>{},
    currentLanguage:()=>language,
    UI_ZH_EN:{ '肩部':'Shoulder','手腕':'Wrist','胸椎／中背部':'Thoracic / mid-back' }
  };
  vm.runInNewContext(extract('window.openDailyEnergyDialog = function() {','window.applyDailyEnergySuggestion = function('),context);
  context.window.openDailyEnergyDialog();
  return {selected, elements, state};
}

test('saved no-discomfort date reopens with no checked areas even with long-term shoulder restriction', () => {
  const daily = body.normalize({
    pains:[],bodyAreas:[],symptoms:[],severity:1,triggers:[],
    duration:'today',persistent:false,knownCondition:'none',redFlags:[]
  });
  const result=openDailyEditor({ weeklyAreas:['shoulder'], todayBody:daily });
  assert.deepEqual(result.selected[0].areas, []);
  assert.ok(result.elements.get('dailyEnergyDialog').wasOpened);
  assert.equal(result.elements.get('dailyOngoingReminder').hidden,false);
  assert.match(result.elements.get('dailyOngoingReminder').textContent,/肩部/);
  assert.deepEqual(Array.from(result.state.assessment.persistentBodyStatus.bodyAreas), ['shoulder']);
});

test('new day without record also starts empty, even with weekly shoulder restriction', () => {
  const result=openDailyEditor({weeklyAreas:['shoulder']});
  assert.deepEqual(result.selected[0].areas,[]);
  assert.equal(result.elements.get('dailySymptomDetails')?.hidden,undefined);
});

test('today wrist symptoms do not preselect weekly shoulder, and daily symptoms remain', () => {
  const daily=body.normalize({
    bodyAreas:['wrist'],symptoms:['tight'],severity:2,triggers:['wristBearing'],duration:'today'
  });
  const result=openDailyEditor({weeklyAreas:['shoulder'],todayBody:daily,language:'en'});
  assert.deepEqual(result.selected[0].areas,['wrist']);
  assert.equal(result.elements.get('dailyPainSeverity').value,'2');
  assert.match(result.elements.get('dailyOngoingReminder').textContent,/Ongoing weekly limits: Shoulder/);
});

test('today actually reported shoulder pain remains checked with no ongoing restriction', () => {
  const daily=body.normalize({bodyAreas:['shoulder'],symptoms:['pain'],duration:'today'});
  const result=openDailyEditor({todayBody:daily});
  assert.deepEqual(result.selected[0].areas,['shoulder']);
  assert.equal(result.elements.get('dailyOngoingReminder').hidden,true);
});

test('saving a no-discomfort daily check-in does not delete long-term constraints', () => {
  const weekly=body.normalize({bodyAreas:['shoulder'],persistent:true});
  const context={
    state:{
      assessment:{pains:[...weekly.pains],persistentBodyStatus:weekly},
      dailyEnergyByDate:{},dailyBodyByDate:{}
    },
    DailyBodyCheckin:body,
    saveState:()=>{},renderAll:()=>{},showToast:()=>{},
    planForWeek:()=>[],weekStartForDate:()=> '2026-11-30',
    effectiveAssessmentForDate:()=>({mode:'stable'}),
    isWeekendRestDay:()=>false,
    torontoDate:()=> '2026-12-02'
  };
  vm.runInNewContext(extract('function saveDailyStatus(', 'function applyWeeklyChannelExclusions('),context);
  context.saveDailyStatus(3,{
    pains:[],bodyAreas:[],symptoms:[],severity:1,triggers:[],
    duration:'today',persistent:false,knownCondition:'none',redFlags:[],
    load:3,recoveryState:'normal',poorSleep:false,heavyCare:false,note:''
  }, '2026-12-02');
  const saved=context.state.dailyBodyByDate['2026-12-02'];
  assert.deepEqual(Array.from(saved.bodyAreas),[]);
  assert.deepEqual(Array.from(saved.pains),[]);
  assert.equal(saved.persistent,false);
  assert.deepEqual(Array.from(context.state.assessment.persistentBodyStatus.bodyAreas),['shoulder']);
  assert.deepEqual(Array.from(context.state.assessment.pains),['shoulder']);
});

test('effective training limits retain ongoing shoulder on an otherwise comfortable day', () => {
  const weekly=body.normalize({bodyAreas:['shoulder'],persistent:true});
  const daily=body.normalize({pains:[],bodyAreas:[],symptoms:[],severity:1,redFlags:[]});
  const applied=body.merge(weekly,daily);
  assert.ok(applied.bodyAreas.includes('shoulder'));
  assert.ok(applied.pains.includes('shoulder'));
});

test('cache and page are versioned together for installed iPad app', () => {
  assert.match(html,/Weekly Reset 3\.8\.5/);
  assert.match(html,/id="dailyOngoingReminder"/);
  assert.match(html,/body-checkin\.js\?v=3\.8\.5/);
  assert.match(html,/app\.js\?v=3\.8\.5/);
  assert.match(serviceWorker,/weekly-reset-3\.8\.5-cache-v1/);
});
