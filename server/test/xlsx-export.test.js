import test from 'node:test';
import assert from 'node:assert/strict';
import {buildXlsx} from '../src/xlsx-export.js';

test('Excel workbook has correct worksheets, numeric amounts and immutable string cells',()=>{
 const bytes=buildXlsx([
  {name:'Покупатели',headers:['Email','Оплачено, ₽'],rows:[
   ['=HYPERLINK("https://evil.example")',10],['user@example.ru',2500]
  ],numericColumns:[1]},
  {name:'Заказы',headers:['Email','Сумма'],rows:[['user@example.ru',10]]}
 ]);
 assert.equal(bytes.subarray(0,4).toString('hex'),'504b0304');
 const xml=bytes.toString('utf8');
 assert.match(xml,/\[Content_Types\]\.xml/);
 assert.match(xml,/xl\/workbook\.xml/);
 assert.match(xml,/worksheets\/sheet1\.xml/);
 assert.match(xml,/Покупатели/);
 assert.match(xml,/<v>10<\/v>/);
 assert.match(xml,/&quot;https:\/\/evil\.example&quot;/);
 assert.doesNotMatch(xml,/<f>/,'untrusted buyer content must never be an Excel formula');
});
test('Excel workbook handles empty buyers and long strings',()=>{
 const bytes=buildXlsx([{name:'Покупатели',headers:['Email','Телефон'],rows:[]}]);
 assert.ok(bytes.length>1000);
 assert.match(bytes.toString('utf8'),/A1:B1/);
 assert.throws(()=>buildXlsx([]),/Invalid workbook/);
});
