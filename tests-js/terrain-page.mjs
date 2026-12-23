import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {chromium} from 'playwright';

/** Serve just one tile and viewer modules, without starting the full viewer. */
export async function terrainPage(t,tx,ty,size,folder,fixtures) {
  const key=tx+'_'+ty;
  const server=createServer(async(req,res)=>{
    const path = req.url.split('?')[0];
    const fixture = fixtures?.get(path);
    if (fixture) {
      if (path.endsWith('.html')) res.setHeader('Content-Type','text/html');
      if (path.endsWith('.png')) res.setHeader('Content-Type','image/png');
      return res.end(fixture);
    }
    if (req.url==='/') {
      res.setHeader('Content-Type','text/html');
      return res.end('<script type="importmap">{"imports":{"three":"/vendor/three-0.160.0/build/three.module.min.js","three/addons/":"/vendor/three-0.160.0/examples/jsm/"}}</script>');
    }
    if (req.url==='/'+folder+'/index.json') {
      return res.end(JSON.stringify({version:1,size,level:6,tiles:[key]}));
    }
    if (req.url==='/favicon.ico') { res.writeHead(204); return res.end(); }
    if (/^\/(src\/client|vendor)\/[\w.\/-]+\.js$/.test(path) && !req.url.includes('..')) {
      res.setHeader('Content-Type','text/javascript');
    } else if (req.url==='/'+folder+'/6/'+tx+'/'+ty+'.png') {
      res.setHeader('Content-Type','image/png');
    } else if (req.url!=='/'+folder+'/'+key+'.bin') {
      res.writeHead(404);
      return res.end();
    }
    try { res.end(await readFile(path.slice(1))); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const browser=await chromium.launch({args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:96,height:96}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  await page.goto('http://127.0.0.1:'+server.address().port);
  return {page,errors};
}
