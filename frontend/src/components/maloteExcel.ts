import * as XLSX from 'xlsx';

type Produto = {
  modelo: string
  category: string
  saldoRestanteCd: number
  lojas: { loja: string, vendaPeriodo: number, estoqueAtual: number, sugestaoEnvio: number }[]
}

export function categoriaMalote(p: Pick<Produto, 'modelo' | 'category'>) {
  const category = p.category.trim() || 'GERAL';
  const key = category.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/S$/, '');
  if (key === 'ACESSORIO' && /^CAPAS?\b/i.test(p.modelo.trim())) return 'Capas';
  const names: Record<string,string> = {
    SMARTPHONE:'Smartphones', TABLET:'Tablets', WEARABLE:'Wearables',
    NOTEBOOK:'Notebooks', ACESSORIO:'Acessórios', CAPA:'Capas'
  };
  return Object.prototype.hasOwnProperty.call(names, key) ? names[key] : category;
}

export function montarMalote(produtos: Produto[], inicio: string, fim: string, codigos: (modelo:string) => string[]) {
  const book = XLSX.utils.book_new();
  type Row = (string | number)[];
  const groups = new Map<string,Row[]>();
  const used = new Set(['history']);
  function append(title:string, rows:Row[], widths:number[], filter=true) {
    const clean = title.replace(/[\\/:?*\[\]\x00-\x1f]/g,' ').trim().replace(/^'+|'+$/g,'') || 'Geral';
    let name = clean.slice(0,31).replace(/'+$/,'');
    for (let i=2; used.has(name.toLowerCase()); i++) {
      const suffix = ' ('+i+')';
      name = clean.slice(0,31-suffix.length)+suffix;
    }
    used.add(name.toLowerCase());
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = widths.map(wch => ({wch}));
    if (filter) ws['!autofilter'] = {ref: ws['!ref']!};
    XLSX.utils.book_append_sheet(book,ws,name);
    return name;
  }
  for (const p of produtos) {
    const cat = categoriaMalote(p);
    const codes = codigos(p.modelo);
    const total = p.lojas.reduce((a,l)=>a+l.sugestaoEnvio,0);
    for (const l of p.lojas) {
      if (l.sugestaoEnvio <= 0) continue;
      if (!groups.has(cat)) groups.set(cat,[]);
      groups.get(cat)!.push([codes.join(' / '),p.modelo,l.loja,l.sugestaoEnvio,cat,
        l.vendaPeriodo,l.estoqueAtual,l.estoqueAtual+l.sugestaoEnvio,total+p.saldoRestanteCd,
        p.saldoRestanteCd,codes.length>1?'Revisar códigos agrupados':codes.length?'':'Sem código no estoque']);
    }
  }
  if (!groups.size) return null;
  const header = ['Código(s) no estoque','Produto','Destino','Qtd. a enviar','Categoria','Vendas no período','Saldo loja','Loja após envio','CD inicial','CD após malote','Conferência'];
  const widths = [25,65,29,16,23,21,14,19,15,20,32];
  const entries = [...groups].sort(([a],[b])=>a.localeCompare(b,'pt-BR'));
  const all = entries.flatMap(([,rows])=>rows.sort((a,b)=>String(a[1]).localeCompare(String(b[1]),'pt-BR')));
  const sum = (rows:Row[])=>rows.reduce((n,r)=>n+Number(r[3]),0);
  const summary:Row[] = [
    ['Malote • CD Taguatinga','De',inicio,'Até',fim],
    ['Sugestões filtradas','Linhas',all.length,'Peças',sum(all)],
    ['A lista geral e as abas por categoria repetem os mesmos envios. Some apenas uma visão.'],
    ['Saldos do CD por produto. Confira os códigos agrupados e as transferências antes de separar.'],
    [],['Categoria','Linhas','Peças','Destinos','Aba']
  ];
  append('Resumo',summary,[33,16,17,16,34],false);
  append('Envios sugeridos',[header,...all],widths);
  for(const [cat,rows] of entries) {
    const tab = append(cat,[header,...rows],widths);
    summary.push([cat,rows.length,sum(rows),new Set(rows.map(r=>r[2])).size,tab]);
  }
  XLSX.utils.sheet_add_aoa(book.Sheets.Resumo,summary,{origin:'A1'});
  book.Sheets.Resumo['!merges'] = ['A3:E3','A4:E4'].map(ref=>XLSX.utils.decode_range(ref));
  return book;
}
