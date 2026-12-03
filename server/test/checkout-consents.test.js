import test from 'node:test';
import assert from 'node:assert/strict';
import {validateCheckoutConsents} from '../src/checkout-consents.js';

test('public offer and personal-data acknowledgment mandatory; marketing voluntary',()=>{
 assert.deepEqual(validateCheckoutConsents({offerConsent:true,personalConsent:true,marketingConsent:true}),{
  offerConsent:true,personalConsent:true,marketingConsent:true
 });
 assert.deepEqual(validateCheckoutConsents({offerConsent:true,personalConsent:true,marketingConsent:false}),{
  offerConsent:true,personalConsent:true,marketingConsent:false
 });
 assert.deepEqual(validateCheckoutConsents({offerConsent:true,personalConsent:true}),{
  offerConsent:true,personalConsent:true,marketingConsent:false
 });
 for(const data of [null,{}, {personalConsent:true},{offerConsent:true},
  {offerConsent:1,personalConsent:true},
  {offerConsent:false,personalConsent:true},
  {offerConsent:true,personalConsent:1},
  {offerConsent:true,personalConsent:false},
  {offerConsent:true,personalConsent:true,marketingConsent:'true'},
  {offerConsent:true,personalConsent:true,marketingConsent:null}]){
  assert.throws(()=>validateCheckoutConsents(data));
 }
});
