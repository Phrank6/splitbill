// Inline core.js + app.js + style.css into one self-contained index.html
const fs = require('fs'), path = require('path');
const r = (f) => fs.readFileSync(path.join(__dirname, 'src', f), 'utf8');
// Bundle the MIT QR encoder (vendor/qrcode, by Kazuhiko Arase) as a tiny CommonJS shim -> window.QRSvg(text)
function bundleQR() {
  const dir = path.join(__dirname, 'vendor', 'qrcode');
  const mods = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => {
    const name = f.replace(/\.js$/, '');
    return JSON.stringify(name) + ':function(module,exports,require){' + fs.readFileSync(path.join(dir, f), 'utf8') + '\n}';
  });
  return `(function(){var defs={${mods.join(',')}},cache={};
function req(n){n=n.replace('./','');if(cache[n])return cache[n].exports;var m={exports:{}};cache[n]=m;defs[n](m,m.exports,req);return m.exports;}
var QRCode=req('index'),L=req('QRErrorCorrectLevel');
window.QRSvg=function(text,px){var q=new QRCode(-1,L.M);q.addData(text);q.make();var n=q.getModuleCount(),b=4,d='';
for(var r=0;r<n;r++)for(var c=0;c<n;c++)if(q.isDark(r,c))d+='M'+(c+b)+','+(r+b)+'h1v1h-1z';
var s=n+2*b;return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+s+' '+s+'" width="'+(px||240)+'" height="'+(px||240)+'" shape-rendering="crispEdges"><rect width="'+s+'" height="'+s+'" fill="#fff"/><path d="'+d+'" fill="#000"/></svg>';};})();`;
}
const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#0f7b5f">
<title>分账 SplitBill</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ctext y='.9em' font-size='90'%3E🧾%3C/text%3E%3C/svg%3E">
<style>${r('style.css')}</style></head>
<body><div id="app"></div>
<script>${bundleQR()}</script>
<script>${r('core.js')}</script>
<script>${r('app.js')}</script>
</body></html>`;
fs.mkdirSync(path.join(__dirname, 'web'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'web', 'index.html'), html);
const ad = path.join(__dirname, 'android', 'app', 'src', 'main', 'assets');
if (fs.existsSync(path.join(__dirname, 'android'))) { fs.mkdirSync(ad, { recursive: true }); fs.writeFileSync(path.join(ad, 'index.html'), html); }
console.log('built web/index.html', html.length, 'bytes');
