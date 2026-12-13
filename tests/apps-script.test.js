'use strict';
// Executes the actual .gs sources against an in-memory SpreadsheetApp double.
// This tests application behavior, not Google service availability or permissions.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createGas } = require('./support/gas-double');
function fixture() {
  const gas = createGas();
  const body = () => ({ submissionKey: crypto.randomUUID(), formVersion:1, fields:{name:'=danger',company:'Buyer',email:'buyer@example.test',phone:'+919876543210',city:'Pune',message:'Reference request'}, fieldSnapshot:{name:{label:'Customer name',type:'text'},company:{label:'Company name',type:'text'},email:{label:'Email',type:'email'},phone:{label:'Phone number',type:'phone'},city:{label:'City',type:'text'},message:{label:'Message',type:'textarea'}}, attachmentCount:0, items:[{productId:'pen',productName:'Pen',quantity:2,unit:'CTN',notes:''},{productId:'book',productName:'Book',quantity:5,unit:'CTN',notes:''}] });
  return { ...gas, body, failNextItems: () => { gas.faults.failItemWrite = true; } };
}
test('worksheet setup reuses mapped sheets and preserves existing headers, values and extra columns', () => {
  const f=fixture();
  f.properties.SHEET_MAP_JSON=JSON.stringify({Enquiries:'Existing Leads'});
  const sheet=f.book.insertSheet('Existing Leads');
  sheet.rows=[['Enquiry ID','Custom Historical Column'],['historic-1','do not delete']];
  f.context.setupSheets(); f.context.setupSheets();
  assert.equal(f.sheets.size,9);
  assert.equal(f.sheets.has('Enquiries'),false);
  assert.deepEqual(sheet.rows[1],['historic-1','do not delete']);
  assert.equal(sheet.rows[0].filter(h=>h==='Enquiry ID').length,1);
  assert.equal(f.sheets.get('Enquiry_Fields').getLastRow(),7);
});
test('Apps Script rejects anonymous, tampered, expired and replayed requests', () => {
  const f=fixture(); f.context.setupSheets();
  assert.equal(f.call({}).code,'UNAUTHORIZED');
  assert.equal(JSON.parse(f.context.doGet().text).ok,false);
  const event=f.envelope('enquiries.submit',f.body());
  assert.equal(f.call(event).ok,true);
  assert.equal(f.call(event).code,'UNAUTHORIZED');
  const modified=f.envelope('enquiries.submit',f.body());
  modified.postData.contents=modified.postData.contents.replace('Reference request','Modified request');
  assert.equal(f.call(modified).code,'UNAUTHORIZED');
  assert.equal(f.call(f.envelope('enquiries.submit',f.body(),null,{timestamp:Date.now()-300000})).code,'UNAUTHORIZED');
});
test('retries create one enquiry and two items, preserve snapshots and reject changed payloads', () => {
  const f=fixture(); f.context.setupSheets(); const body=f.body();
  const first=f.call(f.envelope('enquiries.submit',body)); assert.equal(first.ok,true);
  const again=f.call(f.envelope('enquiries.submit',body));
  assert.equal(again.data.enquiryId,first.data.enquiryId); assert.equal(again.data.duplicate,true);
  const enquiries=f.sheets.get('Enquiries'),items=f.sheets.get('Enquiry_Items');
  assert.equal(enquiries.getLastRow(),2); assert.equal(items.getLastRow(),3);
  assert.equal(enquiries.rows[1][enquiries.rows[0].indexOf('Customer Name')],"'=danger");
  assert.equal(enquiries.rows[1][enquiries.rows[0].indexOf('Phone Number')],"'+919876543210");
  const stored=JSON.parse(enquiries.rows[1][enquiries.rows[0].indexOf('Field Values JSON')]);
  assert.equal(stored.name,'=danger');
  f.sheets.get('Enquiry_Fields').rows[1][1]='Renamed';
  const snapshot=JSON.parse(enquiries.rows[1][enquiries.rows[0].indexOf('Field Snapshot JSON')]);
  assert.equal(snapshot.name.label,'Customer name');
  body.items[0].quantity=7;
  assert.equal(f.call(f.envelope('enquiries.submit',body)).code,'CONFLICT');
  assert.equal(items.getLastRow(),3);
});
test('retry completes an interrupted write without duplicate enquiry/item rows', () => {
  const f=fixture(); f.context.setupSheets(); const body=f.body(); f.failNextItems();
  assert.equal(f.call(f.envelope('enquiries.submit',body)).ok,false);
  assert.equal(f.sheets.get('Enquiries').getLastRow(),2);
  assert.equal(f.sheets.get('Enquiry_Items').getLastRow(),2);
  const pending=f.call(f.envelope('enquiries.list',{offset:0,limit:25},{sub:'admin',email:'admin@example.test'}));
  assert.equal(pending.data.enquiries.length,0);
  const retry=f.call(f.envelope('enquiries.submit',body)); assert.equal(retry.ok,true);
  assert.equal(f.sheets.get('Enquiries').getLastRow(),2);
  assert.equal(f.sheets.get('Enquiry_Items').getLastRow(),3);
});
test('customer records require a signed authorized administrator and include correct quantities', () => {
  const f=fixture(); f.context.setupSheets(); f.call(f.envelope('enquiries.submit',f.body()));
  assert.equal(f.call(f.envelope('enquiries.list',{offset:0,limit:25})).code,'UNAUTHORIZED');
  assert.equal(f.call(f.envelope('enquiries.list',{offset:0,limit:25},{sub:'other',email:'other@example.test'})).code,'UNAUTHORIZED');
  const result=f.call(f.envelope('enquiries.list',{offset:0,limit:25},{sub:'admin',email:'admin@example.test'}));
  assert.equal(result.ok,true); assert.equal(result.data.enquiries.length,1);
  assert.deepEqual(result.data.enquiries[0].items.map(i=>[i.quantity,i.unit]),[[2,'CTN'],[5,'CTN']]);
});
test('Apps Script independently validates signed input and rejects formula execution strings as literal cells', () => {
  const f=fixture(); f.context.setupSheets();
  for (const quantity of [0,-1,1.5]) {
    const p=f.body();p.items[0].quantity=quantity;
    assert.equal(f.call(f.envelope('enquiries.submit',p)).code,'INVALID');
  }
  for (const value of ['=1+1','  =IMPORTXML("x")','+cmd','-cmd','@formula']) assert.equal(f.context.safeCell_(value),"'"+value);
  assert.equal(f.context.safeCell_('ordinary text'),'ordinary text');
  assert.equal(f.sheets.get('Enquiries').getLastRow(),1);
});
