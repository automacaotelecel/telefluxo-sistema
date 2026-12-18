/** TeleFluxo TIM — exportação XLSX OOXML com formatação corporativa.
 * Independente de bibliotecas externas: carregado sob demanda pelo browser.
 * Os dados recebidos aqui JÁ devem respeitar os filtros e o escopo do backend.
 */
export type ExcelColumn = {key:string;label:string;type?:'text'|'number'|'money'|'date';width?:number};
export type ExcelSheet = {name:string;columns:ExcelColumn[];rows:Record<string,unknown>[]};
export type ExcelOptions = {filename:string;title:string;filters?:Record<string,string|number|boolean|undefined>;sheets:ExcelSheet[]};
const encoder = new TextEncoder();
/** Limita os textos aos caracteres permitidos pelo XML 1.0 e pelo Excel.
 * Dados comerciais podem conter controles invisíveis, surrogates quebrados
 * e noncharacters que tornam sheet1.xml ilegível no Excel Desktop.
 */
export function sanitizeExcelText(value:unknown):string {
  let safe='';
  for(const char of String(value??'')){
    const code=char.codePointAt(0) || 0, tail=code & 0xffff;
    if(code===9||code===10||code===13||
       (code>=0x20&&code<=0xd7ff)||
       (code>=0xe000&&code<=0xfffd)||
       (code>=0x10000&&code<=0x10ffff)){
      if(tail!==0xfffe&&tail!==0xffff&&
         !(code>=0xfdd0&&code<=0xfdef)&&
         !(code>=0x7f&&code<=0x9f))safe+=char;
    }
  }
  return safe;
}
const xml=(value:unknown)=>sanitizeExcelText(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');

const colName=(idx:number)=>{let result='';for(let n=idx+1;n;n=Math.floor((n-1)/26))result=String.fromCharCode(65+(n-1)%26)+result;return result;};
const int16=(arr:number[],n:number)=>{arr.push(n&255,(n>>>8)&255);};
const int32=(arr:number[],n:number)=>{arr.push(n&255,(n>>>8)&255,(n>>>16)&255,(n>>>24)&255);};
const crcTable=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let i=0;i<8;i++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;t[n]=c>>>0;}return t;})();
const crc=(data:Uint8Array)=>{let c=0xffffffff;for(const n of data)c=crcTable[(c^n)&255]^(c>>>8);return (c^0xffffffff)>>>0;};
/** Stored ZIP: valid XLSX container with no CPU-heavy compression. */
function packageZip(files:{name:string;content:string}[]):Blob {
 const parts:BlobPart[]=[],directory:number[]=[];let offset=0;
 for(const file of files){const name=encoder.encode(file.name),data=encoder.encode(file.content),check=crc(data),head:number[]=[];
  int32(head,0x04034b50);int16(head,20);int16(head,0);int16(head,0);int16(head,0);int16(head,0);
  int32(head,check);int32(head,data.length);int32(head,data.length);int16(head,name.length);int16(head,0);
  parts.push(new Uint8Array(head).slice(),name.slice(),data.slice());
  int32(directory,0x02014b50);int16(directory,20);int16(directory,20);int16(directory,0);int16(directory,0);int16(directory,0);int16(directory,0);
  int32(directory,check);int32(directory,data.length);int32(directory,data.length);int16(directory,name.length);int16(directory,0);int16(directory,0);int16(directory,0);int16(directory,0);int32(directory,0);int32(directory,offset);
  directory.push(...name);offset+=head.length+name.length+data.length;
 }
 const footer:number[]=[];int32(footer,0x06054b50);int16(footer,0);int16(footer,0);int16(footer,files.length);int16(footer,files.length);
 int32(footer,directory.length);int32(footer,offset);int16(footer,0);
 parts.push(new Uint8Array(directory).slice(),new Uint8Array(footer).slice());
 return new Blob(parts,{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}
const styles=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="&quot;R$&quot; #,##0.00;[Red](&quot;R$&quot; #,##0.00)"/><numFmt numFmtId="165" formatCode="#,##0.##"/></numFmts>
<fonts count="4"><font><sz val="10"/><name val="Aptos"/><color rgb="FF1E293B"/></font><font><b/><sz val="18"/><name val="Aptos Display"/><color rgb="FFFFFFFF"/></font><font><b/><sz val="10"/><name val="Aptos"/><color rgb="FFFFFFFF"/></font><font><b/><sz val="10"/><name val="Aptos"/><color rgb="FF002198"/></font></fonts>
<fills count="7"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF002198"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEB0028"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF0F5FF"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDDEAFB"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="hair"><color rgb="FFDFE8F6"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="10">
<xf numFmtId="0" fontId="0" fillId="5" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyAlignment="1"><alignment vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="5" borderId="1" xfId="0" applyAlignment="1"><alignment vertical="center"/></xf>
<xf numFmtId="164" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="0" fillId="5" borderId="1" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="5" borderId="1" xfId="0" applyNumberFormat="1"/>
</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const inline=(ref:string,val:unknown,style:number)=>`<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(val)}</t></is></c>`;
const cell=(ref:string,val:unknown,type:ExcelColumn['type'],even:boolean)=>{
 if(val==null||val==='')return `<c r="${ref}" s="${even?4:5}"/>`;
 if((type==='number'||type==='money')&&typeof val==='number'&&Number.isFinite(val))return `<c r="${ref}" s="${type==='money'?(even?6:7):(even?8:9)}"><v>${val}</v></c>`;
 return inline(ref,val,even?4:5);
};
function sheetXml(sheet:ExcelSheet,title:string,filterText:string):string{
 const {columns,rows}=sheet;if(!columns.length)throw new Error('Planilha sem colunas.');
 if(rows.length>60000)throw new Error('Exportação acima de 60 mil linhas. Refine os filtros.');
 if(columns.length>60)throw new Error('Máximo de 60 colunas por aba.');
 const last=colName(columns.length-1),maxRow=Math.max(5,rows.length+5);
 const width=columns.map((c,i)=>{const sample=rows.slice(0,80).reduce((m,r)=>Math.max(m,String(r[c.key]??'').length),c.label.length);const size=c.width||Math.min(46,Math.max(14,sample+3));return `<col min="${i+1}" max="${i+1}" width="${size}" customWidth="1"/>`;}).join('');
 const header=columns.map((c,i)=>inline(`${colName(i)}5`,c.label,3)).join('');
 const dataRows=rows.map((r,i)=>{const index=i+6,even=i%2===0;const values=columns.map((c,j)=>cell(`${colName(j)}${index}`,r[c.key],c.type,even)).join('');return `<row r="${index}" ht="20" customHeight="1">${values}</row>`;}).join('');
 return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${last}${maxRow}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="5" topLeftCell="A6" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="16"/><cols>${width}</cols><sheetData>
 <row r="1" ht="37" customHeight="1">${inline('A1',title+'  |  '+sheet.name,1)}</row><row r="2" ht="5" customHeight="1">${inline('A2','',2)}</row>
 <row r="3" ht="25" customHeight="1">${inline('A3',filterText,4)}</row><row r="4" ht="8" customHeight="1"/>
 <row r="5" ht="32" customHeight="1">${header}</row>${dataRows}</sheetData>
 <mergeCells count="3"><mergeCell ref="A1:${last}1"/><mergeCell ref="A2:${last}2"/><mergeCell ref="A3:${last}3"/></mergeCells>
 <autoFilter ref="A5:${last}${maxRow}"/><pageMargins left="0.25" right="0.25" top="0.4" bottom="0.4" header="0.2" footer="0.2"/></worksheet>`;
}
export function downloadTimExcel(options:ExcelOptions){
 if(!options.sheets.length)throw new Error('Nenhuma aba para exportar.');
 if(options.sheets.some(s=>!s.rows.length))throw new Error('Um dos relatórios não possui registros para os filtros escolhidos.');
 const names=new Set<string>();const sheets=options.sheets.map((sheet,index)=>{
  let name=sheet.name.replace(/[\\/?*\[\]:]/g,' ').trim().slice(0,31)||`Dados ${index+1}`;
  if(names.has(name))name=`${name.slice(0,25)} ${index+1}`; names.add(name);return {...sheet,name};
 });
 const filters=Object.entries(options.filters||{}).filter(([,value])=>value!==''&&value!==false&&value!=null).map(([key,value])=>`${key}: ${value}`).join('   |   ');
 const filterText=(filters||'Todos os registros autorizados')+'   ·   Exportado em '+new Date().toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'});
 const files=[
  {name:'[Content_Types].xml',content:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`},
  {name:'_rels/.rels',content:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`},
  {name:'xl/workbook.xml',content:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${sheets.map((s,i)=>`<sheet name="${xml(s.name)}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')}</sheets></workbook>`},
  {name:'xl/_rels/workbook.xml.rels',content:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_,i)=>`<Relationship Id="rId${i+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`},
  {name:'xl/styles.xml',content:styles},
  ...sheets.map((s,i)=>({name:`xl/worksheets/sheet${i+1}.xml`,content:sheetXml(s,options.title,filterText)})),
 ];
 // Previne downloads corrompidos: valida TODAS as partes XML antes de salvar.
 // Falhas de dados não produzem um arquivo que o Excel tenta "reparar".
 if(typeof DOMParser!=='undefined'){
   const parser=new DOMParser();
   for(const file of files){
     if(!file.name.endsWith('.xml')&&!file.name.endsWith('.rels'))continue;
     const parsed=parser.parseFromString(file.content,'application/xml');
     const fault=parsed.getElementsByTagName('parsererror')[0];
     if(fault)throw new Error(`Excel não gerado: XML inválido em ${file.name}. ${sanitizeExcelText(fault.textContent||'')}`);
   }
 }
 const blob=packageZip(files),url=URL.createObjectURL(blob),link=document.createElement('a');
 link.href=url;link.download=options.filename.replace(/[^\w\-\.À-ÿ]/g,'_').replace(/\.xlsx$/i,'')+'.xlsx';document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),10000);
}
export const excelColumn=(key:string,label:string,type?:ExcelColumn['type']):ExcelColumn=>({key,label,type});
export function objectColumns(rows:Record<string,unknown>[]):ExcelColumn[]{
 const keys=[...new Set(rows.flatMap(r=>Object.keys(r)))];
 return keys.map(key=>{const k=key.toLowerCase(),sample=rows.find(r=>r[key]!=null)?.[key];return {key,label:key==='category'?'Categoria real':key==='model'?'Modelo / subcategoria':key==='deposit'?'Depósito':key.replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase()),type:typeof sample==='number'?( /revenue|value|price|cost|commission|franchise|boost|burst|credit|total|premio|valor/i.test(k)?'money':'number'):'text'};});
}
