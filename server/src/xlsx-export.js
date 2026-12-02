// Minimal standards-compliant XLSX (Office Open XML ZIP), zero runtime dependencies.
// All untrusted values are inline STRINGS, never formula cells. No server-side temp files.
const xml=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;')
 .replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;')
 .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'');
function columnName(index){
 let result='';for(let x=index+1;x>0;x=Math.floor((x-1)/26))
  result=String.fromCharCode(65+(x-1)%26)+result;
 return result;
}
function crc32(buffer){
 let crc=0xffffffff;
 for(const b of buffer){
  crc^=b;
  for(let n=0;n<8;n++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
 }
 return (crc^0xffffffff)>>>0;
}
function zip(entries){
 const parts=[],directory=[];let position=0;
 for(const [filename,raw] of entries){
  const name=Buffer.from(filename,'utf8'),data=Buffer.from(raw,'utf8'),crc=crc32(data);
  const local=Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);
  local.writeUInt16LE(0x0800,6); // UTF-8 filename
  local.writeUInt32LE(crc,14);local.writeUInt32LE(data.length,18);local.writeUInt32LE(data.length,22);
  local.writeUInt16LE(name.length,26);
  parts.push(local,name,data);
  const central=Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);
  central.writeUInt16LE(20,6);central.writeUInt16LE(0x0800,8);
  central.writeUInt32LE(crc,16);
  central.writeUInt32LE(data.length,20);central.writeUInt32LE(data.length,24);
  central.writeUInt16LE(name.length,28);central.writeUInt32LE(position,42);
  directory.push(central,name);position+=local.length+name.length+data.length;
 }
 const dir=Buffer.concat(directory),end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50,0);
 end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);
 end.writeUInt32LE(dir.length,12);end.writeUInt32LE(position,16);
 return Buffer.concat([...parts,dir,end]);
}
function sheetXml(headers,rows,numericColumns=[]){
 const all=[headers,...rows];
 if(all.length>1048576||headers.length>16384)throw Error('Excel worksheet row/column limit exceeded');
 const numeric=new Set(numericColumns);
 const rendered=all.map((cells,rowIndex)=>'<row r="'+(rowIndex+1)+'">'+
  cells.map((value,col)=>{
   const ref=columnName(col)+(rowIndex+1);
   if(rowIndex!==0&&numeric.has(col)&&value!==''&&value!==null&&Number.isFinite(Number(value)))
    return '<c r="'+ref+'"><v>'+Number(value)+'</v></c>';
   const safe=xml(String(value??'').slice(0,32767));
   return '<c r="'+ref+'" t="inlineStr"'+(rowIndex===0?' s="1"':'')+
    '><is><t xml:space="preserve">'+safe+'</t></is></c>';
  }).join('')+'</row>').join('');
 const last=columnName(headers.length-1)+Math.max(1,all.length);
 const widths=headers.map((name,i)=>'<col min="'+(i+1)+'" max="'+(i+1)+
  '" width="'+Math.max(12,Math.min(45,String(name).length*1.18+5))+'" customWidth="1"/>').join('');
 return '<?xml version="1.0" encoding="UTF-8"?>'+
 '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'+
 '<dimension ref="A1:'+last+'"/>'+
 '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'+
 '<cols>'+widths+'</cols><sheetData>'+rendered+'</sheetData>'+
 '<autoFilter ref="A1:'+last+'"/></worksheet>';
}
const styles='<?xml version="1.0" encoding="UTF-8"?>'+
 '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'+
 '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts>'+
 '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF24252A"/><bgColor indexed="64"/></patternFill></fill></fills>'+
 '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'+
 '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'+
 '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'+
 '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>'+
 '</styleSheet>';
export function buildXlsx(sheets){
 if(!Array.isArray(sheets)||!sheets.length||sheets.length>8)throw Error('Invalid workbook');
 const ct=['<?xml version="1.0" encoding="UTF-8"?>','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
  '<Default Extension="xml" ContentType="application/xml"/>',
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
  '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'];
 const workbook=['<?xml version="1.0" encoding="UTF-8"?>',
  '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'];
 const rels=['<?xml version="1.0" encoding="UTF-8"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'];
 const entries=[
  ['_rels/.rels','<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
  ['xl/styles.xml',styles]];
 sheets.forEach((s,i)=>{
  const id=i+1,name=xml(String(s.name).slice(0,31));
  workbook.push('<sheet name="'+name+'" sheetId="'+id+'" r:id="rId'+id+'"/>');
  rels.push('<Relationship Id="rId'+id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet'+id+'.xml"/>');
  ct.push('<Override PartName="/xl/worksheets/sheet'+id+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>');
  entries.push(['xl/worksheets/sheet'+id+'.xml',sheetXml(s.headers,s.rows,s.numericColumns)]);
 });
 rels.push('<Relationship Id="rId'+(sheets.length+1)+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
 workbook.push('</sheets></workbook>');ct.push('</Types>');
 entries.push(['[Content_Types].xml',ct.join('')],['xl/workbook.xml',workbook.join('')],
  ['xl/_rels/workbook.xml.rels',rels.join('')]);
 return zip(entries);
}
