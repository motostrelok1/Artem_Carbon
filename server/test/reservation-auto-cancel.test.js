import test from 'node:test';
import assert from 'node:assert/strict';
import {isSafeUnpaidBankState,isSafeTerminalBankState} from '../src/reservation-reconciler.js';

const order={
 id:'12345678-1234-1234-1234-123456789012',
 provider_payment_id:'payment-12345',amount_kopecks:200000
};
const terminal='current-terminal';
const expected={
 Success:true,PaymentId:order.provider_payment_id,OrderId:order.id,
 TerminalKey:terminal,Amount:order.amount_kopecks,Status:'NEW'
};

test('bank identity is required before automatic cancellation of NEW and FORM_SHOWED',()=>{
 for(const status of ['NEW','FORM_SHOWED'])
  assert.equal(isSafeUnpaidBankState({...expected,Status:status},order,terminal),true);
 for(const status of ['CANCELED','REJECTED','AUTHORIZED','CONFIRMED',
  'REFUNDED','PARTIAL_REFUNDED','DEADLINE_EXPIRED','AUTH_FAIL','UNKNOWN'])
  assert.equal(isSafeUnpaidBankState({...expected,Status:status},order,terminal),false);
 for(const mutation of [
  {Success:false},{PaymentId:'payment-other'},{OrderId:'other-order'},
  {TerminalKey:'another-terminal'},{Amount:200001},{Amount:-1},
  {Amount:'not-a-number'}
 ])assert.equal(isSafeUnpaidBankState({...expected,...mutation},order,terminal),false);
 assert.equal(isSafeUnpaidBankState(null,order,terminal),false);
});

test('only verified final CANCELED/REJECTED may release reserved tickets',()=>{
 for(const status of ['CANCELED','REJECTED'])
  assert.equal(isSafeTerminalBankState({...expected,Status:status},order,terminal),true);
 for(const status of ['NEW','FORM_SHOWED','CONFIRMED','AUTHORIZED','REFUNDED'])
  assert.equal(isSafeTerminalBankState({...expected,Status:status},order,terminal),false);
 for(const mismatch of [{PaymentId:'bad'},{OrderId:'wrong'},{Amount:1},
  {TerminalKey:'bad'},{Success:false}])
  assert.equal(isSafeTerminalBankState({...expected,Status:'CANCELED',...mismatch},
   order,terminal),false);
});
