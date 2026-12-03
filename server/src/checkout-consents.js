// Public offer and personal-data consents are mandatory for ALL purchases.
// Marketing updates are always a separate, optional opt-in.
export function validateCheckoutConsents(buyer){
 if(buyer?.offerConsent!==true)
  throw new Error('Подтвердите принятие условий публичной оферты');
 if(buyer?.personalConsent!==true)
  throw new Error('Подтвердите согласие с обработкой персональных данных');
 if(buyer.marketingConsent!==undefined&&typeof buyer.marketingConsent!=='boolean')
  throw new Error('Invalid marketing consent');
 return {offerConsent:true,personalConsent:true,
  marketingConsent:buyer.marketingConsent===true};
}
