export const catalog=Object.freeze({
 video_lesson:{name:'Изготовление карбоновой детали',price:200000},
 carbon_helmet:{name:'Каска карбоновая',price:3500000},
 carbon_spoon:{name:'Ложка карбоновая',price:2500000},
 carbon_knife:{name:'Нож карбоновый',price:1000000},
 // Admin-only, real digital content delivered by email. Never a ticket or lesson.
 promo_carbon_care:{name:'Электронная памятка «Уход за карбоном»',price:1000}
});
export function validateCart(items,{allowPromo=false}={}){
 if(!Array.isArray(items)||items.length!==1)throw new Error('Choose one product');
 const {sku,quantity}=items[0]||{};
 if(!Object.hasOwn(catalog,sku)||!Number.isSafeInteger(quantity)||quantity<1||quantity>100)throw new Error('Invalid product or quantity');
 if(sku==='promo_carbon_care'&&(!allowPromo||quantity!==1))throw new Error('Promo is restricted to the admin fiscal test');
 const amount=catalog[sku].price*quantity;
 if(!Number.isSafeInteger(amount)||amount<=0)throw new Error('Invalid amount');
 return {sku,quantity,unitPrice:catalog[sku].price,amount};
}
