// 记忆星图：可搜索的三维星座团，只读复用现有两个星图接口。
import { installMemoryActions } from './memory-actions.js';
export function starmapClusterPageHtml({
  nameHtml = '伙伴', nameJs = '"伙伴"', workshopWallpaper = false, workshopPoster = false,
} = {}) {
  return String.raw`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>记忆星图 · ${nameHtml}</title>
<style>
*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#050b15;color:#dbe9f5;font:13px/1.65 "Segoe UI","Microsoft YaHei",sans-serif}button,input,select{font:inherit}button{cursor:pointer}button:focus-visible,input:focus-visible,select:focus-visible,canvas:focus-visible{outline:2px solid #99cfef;outline-offset:3px}button{color:#c8def1;border:1px solid #8bb5e52c;background:#152a40d9;border-radius:9px;padding:7px 12px}button:hover{border-color:#a2cdf175;background:#203d57}button:disabled{opacity:.45;cursor:default}[hidden]{display:none!important}#cv{display:block;width:100%;height:100%;touch-action:none;cursor:grab}#cv.drag{cursor:grabbing}.glass{background:#0c192aeb;border:1px solid #8bb5e524;box-shadow:0 8px 30px #0002;backdrop-filter:blur(14px)}.top{position:fixed;top:16px;left:18px;right:18px;z-index:3;display:flex;align-items:flex-start;gap:14px;pointer-events:none}.heading{flex:1;min-width:120px;padding:3px 0;text-shadow:0 2px 10px #000}.heading h1{margin:0;font-size:16px;letter-spacing:5px;font-weight:550;color:#dbeeff}.heading p{margin:4px 0 0;color:#8da8c1;font-size:11px}.heading .preview{color:#e3c18e}.search-wrap{width:290px;pointer-events:auto;border-radius:12px;display:flex;align-items:center;padding:0 10px;gap:6px}.search-wrap span{font-size:18px;color:#81acd2}.search-wrap input{width:100%;min-width:0;color:#dcecf9;border:0;background:none;padding:11px 3px;outline:0;font-size:12px}.search-wrap input::placeholder{color:#7c96ae}.search-wrap button{border:0;padding:2px 5px;background:none;color:#91b0c9}.tools{position:fixed;left:18px;top:86px;z-index:3;display:flex;gap:6px;flex-wrap:wrap;max-width:calc(100vw - 36px)}.tools button{border-radius:18px;font-size:11px;padding:5px 11px;background:#0c192ad9;color:#9bb5cd;display:flex;gap:6px;align-items:center}.tools button[aria-pressed=true]{border-color:#8dc9f477;background:#1c3c55;color:#dfedfb}.tools i{width:6px;height:6px;border-radius:50%}.tools small{opacity:.65}.controls{position:fixed;bottom:17px;left:50%;transform:translateX(-50%);z-index:3;display:flex;gap:6px;padding:7px;border-radius:13px;white-space:nowrap}.controls button,.controls select{border:0;background:none;color:#afcce3;border-radius:8px;padding:6px 9px;font-size:11px}.controls button:hover{background:#9fcaf114}.controls select{border-left:1px solid #8bb5e526;outline:0}.controls option{background:#102238}.foot{position:fixed;bottom:20px;left:20px;color:#7b97b3;font-size:10px;max-width:250px;pointer-events:none}.zoom{position:fixed;bottom:22px;right:20px;color:#91b1cd;font-size:11px;pointer-events:none}.zoom b{font-weight:400;color:#bed7eb}.rail{position:fixed;top:134px;bottom:82px;left:18px;width:260px;z-index:4;border-radius:13px;display:flex;flex-direction:column;overflow:hidden}.rail-head{padding:12px 14px;border-bottom:1px solid #8bb5e51a;font-size:11px;color:#8faec8;display:flex;justify-content:space-between;gap:8px}.rail-head button{font-size:10px;padding:0;border:0;background:none;color:#94bedd}.list{overflow:auto;padding:6px;scrollbar-width:thin;scrollbar-color:#254663 transparent;flex:1;min-height:0}.result{display:block;text-align:left;width:100%;border:0;border-bottom:1px solid #8bb5e50c;background:none;border-radius:7px;padding:10px;color:#c2d8eb}.result:hover,.result.active{background:#8fc9f013}.result strong{font-weight:500;font-size:11px;display:block;color:#a8d1ee;margin-bottom:5px}.result p{font-size:11px;line-height:1.7;margin:0;color:#bed0df;white-space:pre-wrap;overflow-wrap:anywhere}.result small{font-size:9px;color:#748fa8;display:block;margin-top:5px}.list-more{margin:5px;width:calc(100% - 10px);font-size:11px}.empty{padding:24px 16px;color:#8ca9c1;font-size:12px;line-height:1.9;text-align:center}.panel{position:fixed;right:18px;top:134px;bottom:82px;width:320px;border-radius:14px;z-index:5;overflow:hidden;display:flex;flex-direction:column}.panel-head{padding:17px 18px 12px;border-bottom:1px solid #8bb5e51a}.panel-head small{font-size:10px;color:#8cb4d8}.panel h2{font-size:16px;line-height:1.5;font-weight:550;color:#deedfa;margin:5px 22px 4px 0;overflow-wrap:anywhere}.panel .close{position:absolute;right:10px;top:9px;background:none;border:0;font-size:21px;color:#94b4cc;padding:0 6px}.panel-content{overflow:auto;padding:16px 18px;scrollbar-width:thin;scrollbar-color:#254663 transparent}.panel .body{font-size:13px;line-height:1.95;white-space:pre-wrap;overflow-wrap:anywhere;color:#d9e6f0}.panel .meta{font-size:10px;line-height:1.9;color:#86a3bd;margin:8px 0}.field{margin:18px 0}.field h3{font-size:11px;font-weight:500;letter-spacing:1px;margin:0 0 7px;color:#91c1e8}.field p{font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere;margin:0;color:#c8dbea}.panel .jump{margin-top:15px;width:100%;font-size:11px}.message{position:fixed;left:50%;top:45%;transform:translate(-50%,-50%);z-index:2;padding:20px 25px;text-align:center;border-radius:14px;max-width:min(400px,85vw)}.message h2{font-size:16px;margin:0 0 6px;font-weight:500}.message p{font-size:12px;color:#91afc8;margin:0 0 12px}.banner{position:fixed;top:130px;left:50%;transform:translateX(-50%);z-index:6;border-radius:10px;padding:9px 14px;background:#412d22ed;color:#e6c5a0;border:1px solid #d6a06744;max-width:80vw;font-size:11px}.banner button{margin-left:8px;padding:2px 7px;font-size:10px}.tip{position:fixed;z-index:8;pointer-events:none;background:#0c1c2af5;border:1px solid #8bb5e538;padding:10px 12px;border-radius:9px;max-width:265px;font-size:11px;line-height:1.8;color:#bad2e6;white-space:pre-wrap;overflow-wrap:anywhere}.tip b{display:block;color:#e0eef9;font-size:11px;margin-bottom:3px}.help{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(430px,90vw);z-index:10;border-radius:16px;padding:24px;color:#b6cee3}.help h2{font-size:17px;color:#dfedfa;margin:0 0 12px;font-weight:500}.help p{font-size:12px;line-height:2}.help .quiet{font-size:10px;color:#819db8}.help button{width:100%;margin-top:8px}.help-mask{position:fixed;inset:0;z-index:9;background:#02071288}.mini{font-size:10px;color:#7493af;margin-top:3px}.quiet-tag{border:1px solid #9ac0e126;border-radius:5px;display:inline-block;padding:1px 5px;margin-right:6px;color:#b0cce3}.panel-toolbar{display:flex;gap:7px}.panel-toolbar button{font-size:10px;padding:5px 9px}body[data-rail=true] .foot{max-width:250px}
@media(max-width:1150px){.foot{bottom:73px;max-width:none}.zoom{bottom:76px}.controls{bottom:14px}.panel{width:290px}.rail{width:230px}}@media(max-width:760px){.top{left:14px;right:14px;top:12px;flex-wrap:wrap;gap:9px}.heading{flex:1}.heading h1{font-size:15px}.search-wrap{width:100%;order:2}.tools{top:114px;left:14px;gap:5px}.tools button{padding:4px 8px;font-size:10px}.rail{top:155px;left:14px;right:14px;width:auto;bottom:auto;max-height:31vh}.panel{top:auto;left:12px;right:12px;bottom:76px;width:auto;max-height:52vh}.panel-head{padding:12px 16px}.panel-content{padding:12px 16px}.panel h2{font-size:14px}.controls{gap:1px;padding:5px;max-width:calc(100vw - 18px)}.controls button,.controls select{font-size:10px;padding:6px}.foot{display:none}.zoom{right:16px;bottom:68px;font-size:10px}.banner{top:157px;font-size:10px;max-width:92vw}.tip{display:none!important}body[data-panel=true] .rail{display:none}.message{top:50%}}
@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto}}
/* Visual refinement: quieter controls, generous reading panels, clear canvas margins. */
:root{--atlas-ink:#dceaf7;--atlas-muted:#8da6bd;--atlas-stroke:rgba(160,195,235,.15);--atlas-gap:24px}
html,body{background:#030811;color:var(--atlas-ink);font-weight:400;-webkit-font-smoothing:antialiased}
body::before{content:"";position:fixed;inset:0;z-index:1;pointer-events:none;background:linear-gradient(180deg,rgba(2,7,15,.76),transparent 165px,transparent calc(100% - 110px),rgba(2,7,15,.72))}
button{transition:background .18s,border-color .18s,color .18s}
.glass{background:linear-gradient(145deg,rgba(15,29,47,.90),rgba(7,17,32,.93));border-color:var(--atlas-stroke);box-shadow:0 18px 65px rgba(0,0,0,.27),inset 0 1px 0 rgba(219,237,255,.055);backdrop-filter:blur(22px) saturate(115%)}
.top{top:24px;left:26px;right:26px;gap:30px;align-items:center}
.heading{padding:0;min-width:200px}
.kicker{display:flex;align-items:center;gap:7px;margin:0 0 7px;color:#91b6d5;font-size:9px;letter-spacing:2.8px}
.kicker i{display:inline-block;width:4px;height:4px;border-radius:50%;background:#a5d9f3;box-shadow:0 0 10px #b1deff99}
.heading h1{font-size:21px;font-weight:450;letter-spacing:5px;color:#e5f1fc;line-height:1.5}
.heading p{margin-top:7px;font-size:10px;letter-spacing:.3px;color:#8ca6bf}
.heading .preview{font-size:9px;color:#c5b799}
.search-wrap{width:310px;border-radius:14px;padding:0 13px;min-height:47px;box-shadow:0 10px 40px #0002,inset 0 1px 0 #d9edff09}
.search-wrap span{display:flex;align-items:center;color:#8caccc}
.search-wrap input{padding:13px 7px;font-size:12px;letter-spacing:.15px}
.search-wrap input::placeholder{color:#7894ae}
.search-wrap:focus-within{border-color:#94c7ef65;box-shadow:0 0 0 3px #83bded08}
.search-wrap input:focus-visible{outline:0}
.tools{left:26px;top:116px;gap:4px;padding:5px;border:1px solid #91b7df1c;border-radius:16px;background:linear-gradient(130deg,#101f31bf,#091422ca);backdrop-filter:blur(18px);box-shadow:inset 0 1px 0 #deefff06;max-width:calc(100vw - 52px)}
.tools button{border:1px solid transparent;border-radius:11px;background:transparent;padding:6px 10px;font-size:11px;color:#90a9c0;gap:7px;min-height:31px}
.tools button:hover{background:#8cb5d80a;color:#d3e3f3}
.tools button[aria-pressed=true]{border-color:#aacded29;background:linear-gradient(145deg,#27435d96,#1b314a8f);color:#e0edfa;box-shadow:inset 0 1px 0 #d9eaff08}
.tools small{font-size:9px;color:#87a2bc;opacity:.9}
.tools select{color:#c9ddee;background:#112439;border:1px solid #96bce92e;border-radius:9px;min-height:29px;max-width:144px;padding:4px 6px;font:inherit;font-size:11px}
.tools i{height:5px;width:5px;box-shadow:0 0 7px currentColor}
.tools #listButton{margin-left:3px;border-left-color:#a4c5e326;padding-left:13px}
.controls{bottom:23px;gap:3px;padding:7px 9px;border-radius:17px;box-shadow:0 15px 50px #0005,inset 0 1px 0 #deefff0b;max-width:calc(100vw - 40px)}
.controls button,.controls select{font-size:11px;padding:8px 10px;border-radius:10px;min-height:33px;letter-spacing:.15px}
.controls button:hover{background:#a1c8e312;color:#ecf5ff}
.controls #btnRot[aria-pressed=true]{color:#c5e1f6}
.controls #helpButton{width:29px;padding:5px;border:1px solid #97bce72a;border-radius:50%;min-height:27px;height:27px;align-self:center;margin:0 4px;color:#8eafcd}
.controls select{border-left:1px solid #adcce11c;border-radius:0;margin-left:5px;padding-left:13px;color:#9db9cf}
.foot{left:27px;bottom:25px;font-size:9px;line-height:2;color:#6f8ea9;letter-spacing:.2px}
.zoom{right:28px;bottom:27px;font-size:10px;color:#7895ad;line-height:2}
.zoom b{font-size:11px;color:#b5d2e9}
.rail,.panel{top:177px;bottom:102px;border-radius:19px;border-color:#9cc4e22c}
.rail{left:24px;width:264px}
.panel{right:24px;width:326px}
.rail-head{padding:16px 17px;font-size:11px;color:#9bb7d0;border-bottom-color:#9ab8d217;min-height:51px}
.rail-head button{font-size:10px;color:#90b6d5}
.list{padding:8px 9px}
.result{padding:12px 11px;border-radius:10px;border-bottom-color:#b1cde90a}
.result strong{font-size:11px;font-weight:500;letter-spacing:.25px;color:#aed0ed;margin-bottom:7px}
.result p{font-size:11px;line-height:1.85;color:#b3c9dc}
.result small{font-size:9px;color:#7894ad;margin-top:7px}
.result:hover,.result.active{background:#96bfe40d}
.result.active{box-shadow:inset 2px 0 0 #a6d6f2}
.panel-head{padding:22px 22px 16px;background:linear-gradient(145deg,#34506f16,transparent);border-bottom-color:#a0c2df1a}
.panel-head small{font-size:9px;letter-spacing:1.3px;color:#89b4d7}
.panel h2{margin-top:8px;margin-bottom:9px;font-size:18px;font-weight:500;letter-spacing:.5px;line-height:1.55}
.panel .meta{font-size:10px;color:#819fb9;line-height:2;margin-bottom:0}
.panel .close{top:14px;right:14px;color:#8daec8;font-size:20px}
.panel-content{padding:21px 22px}
.panel .body{font-size:13px;line-height:2.05;letter-spacing:.2px;color:#d6e5f2}
.field{margin:4px 0 23px}
.field h3{color:#94bfdc;font-size:10px;letter-spacing:1.5px;margin-bottom:10px}
.field p{font-size:12px;line-height:1.95;color:#bdcfe1}
.panel .jump{padding:11px;border-radius:11px;border-color:#8db3d729;background:#2a466113;font-size:11px;margin-top:22px}
.message{border-radius:19px;padding:24px 30px}
.message h2{font-weight:450;letter-spacing:1px}
.banner{top:173px;border-radius:12px;font-size:11px}
.tip{max-width:278px;padding:13px 15px;border-radius:12px;background:linear-gradient(135deg,#102338f5,#0a1628f5);border-color:#9bc4e43b;box-shadow:0 14px 45px #0005;line-height:1.9;font-size:11px}
.tip b{font-size:11px;letter-spacing:.4px;margin-bottom:5px;color:#daebfa}
.tip .mini{font-size:9px;color:#7297b5;margin-top:5px}
.tip{top:0;left:0;will-change:transform}
#cv.pointing:not(.drag){cursor:pointer}
.help{border-radius:22px;padding:29px}
.help h2{font-size:18px;font-weight:450;letter-spacing:.8px}
.help p{line-height:2.1}
@media(min-width:1450px){.top{left:34px;right:34px;top:29px}.tools{left:34px;top:126px}.rail,.panel{top:188px;bottom:110px}.rail{left:32px;width:280px}.panel{right:32px;width:344px}.search-wrap{width:336px}.controls{bottom:29px}.foot{left:36px;bottom:30px}.zoom{right:36px;bottom:32px}}
@media(max-width:1180px){.top{top:22px;left:23px;right:23px;gap:16px}.search-wrap{width:285px}.tools{left:23px;top:112px}.rail,.panel{top:173px;bottom:103px}.rail{left:22px;width:242px}.panel{right:22px;width:302px}.controls{bottom:20px}.foot{bottom:86px;left:24px;max-width:none;font-size:9px}.zoom{bottom:87px;right:24px}.panel h2{font-size:17px}}
@media(max-width:1100px){body[data-panel=true] .rail{display:none}}
@media(max-width:760px){.top{top:17px;left:17px;right:17px;gap:12px}.heading{min-width:160px}.kicker{font-size:8px;margin-bottom:5px;letter-spacing:2px}.heading h1{font-size:20px;letter-spacing:4px}.heading p{font-size:9px;margin-top:5px}.search-wrap{width:100%;min-height:43px;border-radius:13px;padding:0 11px}.search-wrap input{font-size:11px;padding:10px 5px}.tools{top:151px;left:16px;max-width:calc(100vw - 32px);padding:4px;border-radius:13px;gap:1px;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none}.tools button{font-size:10px;padding:5px 8px;min-height:28px;border-radius:9px;white-space:nowrap;gap:4px}.tools small{font-size:8px}.tools #listButton{padding-left:9px;margin-left:1px}.tools i{height:4px;width:4px}.rail{top:202px;left:16px;right:16px;width:auto;bottom:auto;max-height:30vh;border-radius:15px}.rail-head{padding:11px 14px;min-height:42px}.panel{left:13px;right:13px;top:auto;bottom:94px;width:auto;max-height:52vh;border-radius:18px}.panel-head{padding:16px 18px 13px}.panel h2{font-size:16px;margin-top:5px;margin-bottom:6px}.panel-content{padding:16px 18px}.panel .body{font-size:12px;line-height:1.95}.controls{bottom:18px;padding:6px;max-width:calc(100vw - 24px);gap:1px;border-radius:14px;overflow-x:auto;scrollbar-width:none;justify-content:flex-start}.controls button,.controls select{font-size:10px;padding:6px 8px;min-height:31px;flex-shrink:0}.controls select{padding-left:9px;margin-left:1px}.controls #helpButton{flex:0 0 25px;width:25px;height:25px;min-height:25px;margin:0 2px}.zoom{bottom:76px;right:18px;font-size:9px}.foot{display:none}.banner{top:200px;font-size:10px}.message{top:53%;padding:20px 22px}body[data-panel=true] .rail{display:none}}
@media(prefers-reduced-motion:reduce){button{transition:none}}

.memory-nav{display:flex;align-items:center;gap:8px;justify-content:space-between;margin:21px 0 4px;padding-top:15px;border-top:1px solid #9ac4df18}.memory-nav button{font-size:11px;padding:7px 10px}.memory-nav span{font-size:10px;color:#789ab6;white-space:nowrap}.controls{flex-wrap:wrap;justify-content:center;max-width:calc(100vw - 40px)}.controls #btnLabels{color:#c1ddef}@media(max-width:1180px){.controls{max-width:calc(100vw - 36px)}.foot{bottom:108px}.zoom{bottom:107px}}@media(max-width:760px){.controls{width:calc(100vw - 26px);max-width:none;flex-wrap:wrap;overflow:visible;gap:1px}.controls button,.controls select{font-size:9px;padding:5px 7px;min-height:28px}.zoom{bottom:106px}.panel{bottom:123px}.rail{max-height:27vh}.memory-nav button{font-size:10px}.controls select{max-width:100px}}

/* LOADER_V1：载入动画 */
#loader{position:fixed;inset:0;z-index:99;display:flex;flex-direction:column;align-items:center;justify-content:center;
  background:radial-gradient(ellipse at 50% 45%, #0b1a2a 0%, #050b12 70%);transition:opacity .7s ease, visibility .7s ease}
#loader.done{opacity:0;visibility:hidden;pointer-events:none}
#loader .ring{width:86px;height:86px;border-radius:50%;border:1px solid rgba(159,192,245,.35);position:relative;
  animation:pulse 2.1s ease-out infinite}
#loader .ring::after{content:"";position:absolute;inset:0;border-radius:50%;
  border-top:1px solid rgba(214,236,255,.9);animation:spin 1.6s linear infinite}
#loader .dots{display:flex;gap:9px;margin-top:22px}
#loader .dots i{width:7px;height:7px;border-radius:50%;background:#9fc0f5;opacity:.25;animation:swim 1.5s ease-in-out infinite}
#loader .dots i:nth-child(2){animation-delay:.2s}
#loader .dots i:nth-child(3){animation-delay:.4s}
#loader .txt{margin-top:18px;color:#bcd4f0;font-size:13px;letter-spacing:.12em}
#loader .sub2{margin-top:8px;color:#6f89a8;font-size:11px;letter-spacing:.08em}
@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(159,192,245,.28)}70%{box-shadow:0 0 0 26px rgba(159,192,245,0)}100%{box-shadow:0 0 0 0 rgba(159,192,245,0)}}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes swim{0%,100%{opacity:.2;transform:translateY(0)}50%{opacity:1;transform:translateY(-5px)}}
@media(prefers-reduced-motion:reduce){#loader,#loader .ring,#loader .ring::after,#loader .dots i{animation:none;transition:none}}
</style><style>
.panel.anchored{right:auto;bottom:auto;border-color:#afcdec51;background:linear-gradient(155deg,#19263aef,#0b1322f7 64%);box-shadow:0 22px 70px #000a,inset 0 1px #c9dfff1f;transform-origin:var(--card-origin,50%) top}
.panel.anchored .panel-head{position:relative;border-bottom-color:#abc9e324;padding-left:23px}
.panel.anchored .panel-head::before{content:"";position:absolute;left:0;top:18px;bottom:18px;width:2px;background:linear-gradient(transparent,var(--card-color,#b5d7f5),transparent)}
.panel.anchored .panel-head small{color:var(--card-color,#b5d7f5);letter-spacing:.7px}
.panel.anchored .close{z-index:1}
.panel.anchored{opacity:0;transform:translateY(7px) scale(.985);transition:opacity .18s ease,transform .22s cubic-bezier(.2,.7,.25,1)}
.panel.anchored.open{opacity:1;transform:none}
@starting-style{.panel.anchored.open{opacity:0;transform:translateY(7px) scale(.985)}}
@media(max-width:1100px){body[data-panel=true]:has(.panel.anchored) .rail{display:flex;visibility:hidden}}
#panelLink{position:fixed;inset:0;width:100%;height:100%;z-index:4;pointer-events:none;overflow:visible}
#panelLink{transition:opacity .18s ease}
#panelLink.closing{opacity:0}
#panelLink path{fill:none;stroke-width:1;stroke-opacity:.76;vector-effect:non-scaling-stroke;stroke-dasharray:1;animation:link-open .34s ease-out both}
@keyframes link-open{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
@media(prefers-reduced-motion:reduce){.panel.anchored,#panelLink,#panelLink path{animation:none;transition:none}}

#sky{position:fixed;inset:0;overflow:hidden;pointer-events:none;background:#080b12}
#sky::before{content:"";position:absolute;inset:0;background:
  radial-gradient(ellipse at 32% 62%,#222530 0%,transparent 45%),linear-gradient(155deg,#090e18,#090b13 65%,#131522)}
#skyPhoto{position:absolute;inset:-3%;width:106%;height:106%;object-fit:cover;object-position:50% 50%;pointer-events:none;will-change:transform}
body[data-workshop] #sky::before{background:#04060b}
body[data-workshop] .sky-credit,body[data-workshop] #skyPhoto:not([src]){visibility:hidden}
#workshopPoster{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none}
#workshopWallpaper{position:absolute;inset:0;width:100%;height:100%;border:0;opacity:0;pointer-events:none;transition:opacity .24s ease-out}
@media(prefers-reduced-motion:reduce){#workshopWallpaper{transition:none}}
body[data-workshop-ready] #workshopWallpaper{opacity:1}
body[data-workshop-ready] #skyPhoto,body[data-workshop-ready] .sky-credit{visibility:hidden}
#cv{position:relative;background:transparent}
body::before{background:linear-gradient(180deg,rgba(4,6,11,.65),transparent 190px,transparent calc(100% - 100px),rgba(4,6,11,.65))}
.glass,.tools{border:1px solid rgba(193,196,209,.19);background:linear-gradient(125deg,rgba(18,22,30,.87),rgba(11,14,21,.88));box-shadow:0 12px 32px #0003;backdrop-filter:blur(16px)}
.heading .kicker{color:#d1c09d;gap:9px;letter-spacing:2px}
.kicker i{width:19px;height:1px;background:#ceb68a;box-shadow:none;border-radius:0}
.heading h1{font:500 clamp(24px,2.15vw,34px)/1.25 "Noto Serif SC","Songti SC","SimSun",serif;letter-spacing:.13em;color:#fbf6ec;text-shadow:0 2px 15px #000}
.heading p,.foot,.zoom,.zoom b{color:#c3c8d1;font-variant-numeric:tabular-nums}
.search-wrap,.tools,.controls,.rail,.panel,.tip,.message,.help{border-radius:9px}
.search-wrap input::placeholder{color:#b0b4bf}
.tools button,.controls button,.controls select{color:#c4c8d1}
.tools button[aria-pressed=true]{color:#fff3d8;border-color:#d3bd8f52;background:#77644538;box-shadow:none}
.tools select{background:#151a23;border-color:#929ba438;color:#e1e3e9}
.tools small{color:#a7acb6}
.controls{width:max-content;padding:5px 7px;gap:2px}
@media(max-width:760px){.controls{width:calc(100vw - 26px)}}
.controls button:hover,.result:hover{background:#bfab8920;color:#fff3dc}
.controls select{color:#d4c4a5;border-color:#ac9b8060}
.panel h2,.help h2,.message h2{font-family:"Noto Serif SC","Songti SC","SimSun",serif;color:#f4eddd}
.rail-head,.panel-head{border-color:#b4ac992e}
.result strong,.field h3,.panel-head small{color:#d7c6a4}
.result.active{box-shadow:inset 2px 0 0 #d8c398}
.sky-credit{position:fixed;right:28px;bottom:10px;z-index:3;color:#c7c0b4;font-size:10px;line-height:1.35;text-underline-offset:3px;text-shadow:0 1px 4px #000}
.sky-credit:hover{color:#f4e4c8}
@media(max-width:760px){.sky-credit{right:18px;bottom:5px;font-size:9px}}
@media(min-width:761px){.heading .preview{margin-top:3px}.tools{top:113px}.search-wrap{width:min(28vw,330px);min-height:41px}.search-wrap input{padding:10px 7px}.foot{line-height:1.7}}
@media(max-width:760px){.top{gap:9px}.tools{top:151px}.heading h1{font-size:25px}.controls{gap:0}.glass,.tools{backdrop-filter:blur(10px)}#skyPhoto{object-position:54% 50%}}
:root[data-glass] :is(.glass,.tools,.panel.anchored) {
  background:linear-gradient(128deg,color-mix(in srgb,var(--glass-color) var(--glass-opacity),transparent),color-mix(in srgb,var(--glass-dark) var(--glass-opacity),transparent));
  backdrop-filter:blur(var(--glass-blur)) saturate(118%);
}
:root[data-glass='transparent'] :is(.glass,.tools,.panel.anchored) {
  background:transparent;
  backdrop-filter:none;
}
</style></head><body${workshopWallpaper ? ' data-workshop' : ''}>
<div id="loader"><div class="ring"></div><div class="dots"><i></i><i></i><i></i></div>
  <div class="txt">正在把记忆铺成星空</div><div class="sub2" id="loaderSub">连接记忆库…</div></div>
<div id="sky" aria-hidden="true">
  <img id="skyPhoto" ${workshopWallpaper ? 'data-fallback' : 'src'}="/starmap/assets/deep-sky.webp" alt="" decoding="async" fetchpriority="high" draggable="false">
  ${workshopWallpaper && workshopPoster ? '<img id="workshopPoster" src="/starmap/assets/workshop-poster" alt="" fetchpriority="high" draggable="false">' : ''}
  ${workshopWallpaper ? '<iframe id="workshopWallpaper" title="深海鲸动态背景" sandbox="allow-scripts" tabindex="-1" referrerpolicy="no-referrer" data-src="/starmap/assets/workshop-wallpaper.html"></iframe>' : ''}
</div>
<canvas id="cv" tabindex="0" aria-label="三维记忆星图，可用鼠标拖动或触摸旋转；也可使用搜索和记忆列表浏览"></canvas>
<header class="top"><div class="heading"><div class="kicker"><i></i>${nameHtml} · 记忆宇宙</div><h1>记忆星图</h1><p id="sub" role="status" aria-live="polite">正在点亮记忆…</p><p id="previewLabel" class="preview" hidden>样例预览 · 不连接真实记忆</p></div><div class="search-wrap glass"><span aria-hidden="true"><svg width="17" height="17" viewBox="0 0 24 24" fill="none"><circle cx="10.5" cy="10.5" r="6.5" stroke="currentColor" stroke-width="1.4"/><path d="M15.5 15.5 20 20" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></span><input id="search" type="search" placeholder="搜索人物、主题或记忆正文" aria-label="搜索当前载入的记忆" maxlength="150" autocomplete="off"><button id="clearSearch" aria-label="清空搜索" hidden>×</button></div></header>
<nav class="tools" aria-label="筛选记忆"><button data-scope="all" aria-pressed="true">全部 <small id="count-all">0</small></button><button data-scope="owner" aria-pressed="false"><i style="background:#9ddbb7"></i>主人 <small id="count-owner">0</small></button><button data-scope="friend" aria-pressed="false"><i style="background:#a6c9f7"></i>朋友 <small id="count-friend">0</small></button><button data-scope="group" aria-pressed="false"><i style="background:#e8c58e"></i>群 <small id="count-group">0</small></button><button data-scope="self" aria-pressed="false"><i style="background:#c5b0ed"></i>她自己 <small id="count-self">0</small></button><select id="category" aria-label="记忆主题分类" hidden></select><button id="listButton" aria-pressed="false">记忆列表</button></nav>
<aside id="rail" class="rail glass" hidden aria-label="记忆搜索结果"><div class="rail-head"><span id="resultLabel"></span><button id="clearFilters">清除筛选</button></div><div id="results" class="list"></div></aside>
<svg id="panelLink" aria-hidden="true" hidden><path pathLength="1"></path></svg>
<aside id="panel" class="panel glass" hidden aria-label="记忆详情"><button id="panelX" class="close" aria-label="关闭详情">×</button><div class="panel-head"><small id="panelType"></small><h2 id="panelTitle"></h2><div id="panelMeta" class="meta"></div></div><div id="panelContent" class="panel-content"></div></aside>
<div id="message" class="message glass"><h2 id="messageTitle">正在点亮星图</h2><p id="messageText">记忆会在这里聚成星座。</p><button id="retry" hidden>重新读取</button></div>
<div id="banner" class="banner" role="status" hidden><span id="bannerText"></span><button id="bannerRetry">重试</button></div>
<div class="controls glass"><button id="btnRot" aria-pressed="true">暂停自转</button><button id="btnReset">适应全图</button><button id="btnLabels" title="切换少量漫游、全部显示和仅聚焦标签">标签：漫游</button><button id="btnLines">辅助线：聚焦</button><button id="refresh">刷新</button><select id="quality" aria-label="绘制画质"><option value="balanced">均衡画质</option><option value="low">省电画质</option><option value="high" selected>精细画质</option></select>
<select id="frameRate" aria-label="星图目标帧率" title="星图目标帧率，自动模式在 30 和 60 FPS 间切换"><option value="auto" selected>自动帧率</option><option value="30">30 FPS</option><option value="60">60 FPS</option><option value="120">120 FPS</option><option value="144">144 FPS</option></select><button id="helpButton" aria-label="查看操作说明">?</button></div>
<div class="foot">拖动旋转 · Shift 拖动平移 · 滚轮缩放<br>点星星读全文，点星座看人物与主题</div><div class="zoom"><b id="zoomLabel">100%</b> · <span id="updated">尚未同步</span></div>
<a class="sky-credit" href="https://www.eso.org/public/images/eso0932a/" target="_blank" rel="noopener noreferrer" title="银河实拍原图与授权信息">ESO/S. Brunier</a>
<div id="tip" class="tip" hidden></div><div id="helpMask" class="help-mask" hidden></div><section id="help" class="help glass" hidden aria-label="星图操作说明"><h2>在星海里，找到一段记忆</h2><p>搜索正文或人物名称，点击结果即可定位并阅读全文。分类和搜索可以同时使用。</p><p>拖动旋转；右键或按住 Shift 拖动平移；滚轮围绕鼠标缩放。触屏可单指旋转、双指缩放。空格暂停自转，Esc 关闭详情并返回刚才视角，/ 开始搜索；阅读记忆时按左右方向键切换上一条、下一条。</p><p class="quiet">标签默认每次只浮现少量，约 11 秒轮换；鼠标指向和选中的星座会保持显示。可切换“全部”或“聚焦”标签模式。星座按记忆的作用域与主题分组。星间细线只辅助观察布局，不代表已经证实的人际或语义关系。搜索范围以当前载入的记忆为准。</p><button id="helpClose">知道了</button></section>
<script>
'use strict';
const TOKEN = new URLSearchParams(location.search).get('token') || '';
const $=id=>document.getElementById(id),cv=$('cv'),ctx=cv.getContext('2d'),tip=$('tip');
const memoryActions=(${installMemoryActions.toString()})();
const COLORS={owner:'#9ddbb7',friend:'#a6c9f7',group:'#e8c58e',self:'#c5b0ed',other:'#adc4d4'};
const STAR_TINTS=['#d7ede9','#cadaff','#ffe3b9','#e8dcf8','#e3e7ee'];
const STAR_CORONAS=['#8ebcb2','#8ea9db','#cba376','#bda2cb','#aab4c5'];
const STAR_SPECTRA=[
  {core:'#f1f7ff',light:'#c8dfff'},
  {core:'#feffff',light:'#ecefff'},
  {core:'#fff9eb',light:'#ffe0a8'},
];
const SCOPE_INDEX=new Map(Object.keys(COLORS).map((scope,i)=>[scope,i]));
const BREATH_PERIODS=[13,17,19,23,29,31];
const HIT_CELL=24;
const ORBIT_VIEW={rotY:.35,rotX:-.28};
const NAMES={owner:'主人',friend:'朋友',group:'群',self:'她自己',other:'其他'};
const LEVELS={soul:'人格',user:'用户',project:'项目',fact:'事实',lesson:'经验',topic:'话题',rules:'规则'};
const SCOPE_NAMES=Object.values(NAMES);
const SOURCE=/^\/bridge\/[a-f0-9]{48}(?=\/starmap\/)/.exec(location.pathname)?.[0]||'';
const SYNC_MS=10000;
let category='',catalogRevision='',catalog=false,searchIds=null,searchRequest=null,searchVersion=0,articleRequest=null,articleVersion=0;
const api=route=>SOURCE+route;
const motionPreference=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)');
let reduced=!!motionPreference?.matches;
const G={nodes:[],groups:[],edges:[],byId:new Map(),visible:[],visibleIds:new Set(),...ORBIT_VIEW,zoom:1,cam:580,panX:0,panY:0,autoRot:!reduced,hover:null,selected:null,selectedGroup:null,scope:'all',query:'',showList:false,lines:'focus',quality:'high',frameRate:'auto',sceneTime:0,labelTime:0,labelMode:'ambient',labelLayout:new Map(),returnView:null,coreBodies:null,coreClock:0,dirty:true,loaded:false,raw:0,total:0,lastSignature:'',projs:[],gps:[],labelBoxes:[],listLimit:40};
let W=0,H=0,DPR=1,lastFrame=null,raf=0,entityRequest=null,entityVersion=0,loadVersion=0,loadRequest=null,searchTimer=0;
const sprites=new Map();
const memoryTextures=[];
const smallMemoryTextures=[];
const diffractionOffset=STAR_CORONAS.length*STAR_SPECTRA.length;
const skyPhoto=$('skyPhoto');
const workshopFrame=$('workshopWallpaper');
let skyTransform='';
let workshopReady=false,workshopPaused=false,workshopPointer=null;
let sceneOnscreen=true,nextDrawAt=0,lastZoomText='',visibleCounts=null,visibleCountsKey=null,labelOrderKey=null,labelOrder=[];
let edgesByNode=new Map(),edgesByGroup=new Map(),edgePlan=null;
let projectionTick=0,hitHeads=new Int32Array(0),hitNext=new Int32Array(0);
let hitPitch=0,hitRows=0,hitProjection=-1,hoverPointer=null,hoverPending=false,rotationRate=1;
let cameraView=null,starGeometry=null;
const arrivingStars=[];
const starBands=BREATH_PERIODS.map(()=>[]);
const faintStarBands=STAR_TINTS.flatMap(()=>BREATH_PERIODS.map(()=>[]));
const starHighlights=new Map();
let galaxyDust=null,dustLayer=null;
// STAR_ENTRY_V1: one camera transition and one silk sequence, both driven by
// the existing scene clock. Re-selection replaces them rather than queuing work.
const ENTRY={focus:620,returnMs:520,stagger:90,grow:520,hold:1600,fade:420};
let entry=null,silk=null,closingCard=null,cardBounds=null;
function cancelEntry(keepOverview=false){
  if(entry?.returning&&!keepOverview)G.returnView=null;
  entry=null;silk=null;
}
function number(value,fallback=0){const n=Number(value);return Number.isFinite(n)?n:fallback;}
function clamp(v,min,max){return Math.max(min,Math.min(max,v));}
function hash(s){s=String(s);let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619);}return h>>>0;}
function random(id,salt){let h=hash(String(id)+'|'+salt);h=Math.imul(h^(h>>>16),0x21f0aaad);h=Math.imul(h^(h>>>15),0x735a2d97);return((h^(h>>>15))>>>0)/4294967296;}
function normalized(s){return String(s??'').normalize('NFKC').toLocaleLowerCase();}
function create(tag,text,className){const n=document.createElement(tag);if(text!==undefined)n.textContent=String(text);if(className)n.className=className;return n;}
function date(ts){return ts?new Date(ts).toLocaleString('zh-CN',{year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}):'时间未记录';}
function mark(){G.dirty=true;if(sceneOnscreen&&!document.hidden&&!G.suspended&&!raf)raf=requestAnimationFrame(frame);}
function setAuto(value){if(value)cancelEntry();G.autoRot=value;$('btnRot').textContent=value?'暂停自转':'开始自转';$('btnRot').setAttribute('aria-pressed',String(value));mark();}
function message(title,text,retry=false){$('messageTitle').textContent=title;$('messageText').textContent=text;$('retry').hidden=!retry;$('message').hidden=false;}
function banner(text){$('bannerText').textContent=text;$('banner').hidden=!text;}
async function request(route,signal){const response=await fetch(route,{headers:{'x-console-token':TOKEN},signal,cache:'no-store'});const data=await response.json();if(!response.ok||!data||data.ok===false)throw Error(data&&data.error||'读取失败（'+response.status+'）');return data;}
function resize(){
  const width=Math.max(1,innerWidth),height=Math.max(1,innerHeight);
  const qualityScale=G.quality==='low'?1:G.quality==='high'?2:1.5;
  const scale=Math.min(window.devicePixelRatio||1,qualityScale,Math.sqrt(5200000/(width*height)));
  if(width===W&&height===H&&scale===DPR){mark();return;}
  W=width;H=height;DPR=scale;
  cv.width=Math.max(1,Math.round(W*DPR));cv.height=Math.max(1,Math.round(H*DPR));
  if(ctx)ctx.setTransform(DPR,0,0,DPR,0,0);
  const selected=G.byId.get(G.selected);
  if(entry?.id){
    const center=viewCenter();entry.endY=focusHeight(center.y)-center.y;
  }else if(selected&&!closingCard&&!$('panel').hidden&&$('panel').classList.contains('anchored')){
    anchorPanelTo(project(selected.x,selected.y,selected.z),selected.scope);
  }
  mark();
}
const sceneRail=$('rail'),scenePanel=$('panel'),sceneTools=document.querySelector('.tools'),sceneControls=document.querySelector('.controls');
let viewportCache=null;
const layoutObserver=typeof ResizeObserver==='function'?new ResizeObserver(changes=>{
  viewportCache=null;
  if(changes.some(change=>change.target===scenePanel))cardBounds=null;
  mark();
}):null;
if(layoutObserver)for(const element of [sceneRail,scenePanel,sceneTools,sceneControls])layoutObserver.observe(element);
function sceneViewport(){
  const wide=W>=1450,narrow=W<=1180,mobile=W<=760,panelOpen=!scenePanel.hidden&&!scenePanel.classList.contains('anchored');
  const leftRail=!sceneRail.hidden&&!mobile&&!(W<=1100&&panelOpen);
  if(layoutObserver&&viewportCache?.width===W&&viewportCache.height===H&&viewportCache.leftRail===leftRail&&
    viewportCache.panelOpen===panelOpen)return viewportCache.bounds;
  const measured=element=>{const rect=element.getBoundingClientRect?.();return rect&&rect.width>0?rect:null;};
  const railRect=leftRail&&measured(sceneRail),panelRect=panelOpen&&measured(scenePanel),toolsRect=measured(sceneTools),controlRect=measured(sceneControls);
  const left=leftRail?(railRect?railRect.right+22:wide?336:narrow?286:310):mobile?24:44;
  const right=panelOpen&&!mobile?(panelRect?panelRect.left-22:W-(wide?400:narrow?346:372)):W-(mobile?24:44);
  const top=toolsRect?toolsRect.bottom+23:mobile?207:wide?187:174;
  let bottom=controlRect?controlRect.top-24:H-(mobile?100:112);
  if(mobile&&panelOpen)bottom=panelRect?panelRect.top-16:Math.max(top+50,H*.48-110);
  const bounds={left,right:Math.max(left+120,right),top,bottom:Math.max(top+50,bottom)};
  viewportCache={width:W,height:H,panelOpen,leftRail,bounds};
  return bounds;
}
function viewCenter(){const v=sceneViewport();return{x:(v.left+v.right)/2,y:(v.top+v.bottom)/2};}
function project(x,y,z){return sceneProjection(sceneViewport())(x,y,z);}
function fit(){
  cancelEntry();
  const v=sceneViewport(),width=v.right-v.left,height=v.bottom-v.top;
  Object.assign(G,ORBIT_VIEW);G.cam=580;
  G.zoom=clamp(Math.min(width/745,height/585),.28,2);
  G.panX=0;G.panY=0;clearHover();mark();
}
function build(data){
  const memories=(Array.isArray(data.memories)?data.memories:[]).filter(m=>m&&String(m.content??'').trim());
  G.raw=memories.length;G.total=Math.max(G.raw,number(data.stats&&data.stats.memories));
  const signature=data.page?.revision||JSON.stringify(memories.map(m=>[m.id,m.content,m.scope,m.subject,m.importance,m.hits,m.depth,m.ts]));
  if(signature===G.lastSignature&&G.loaded)return false;
  const oldNodes=G.byId,oldGroups=new Map(G.groups.map(g=>[g.key,g])),now=performance.now();
  const softHaloFraction=Math.min(.68,2400/Math.max(1,G.total));
  G.lastSignature=signature;
  const map=new Map(),ids=new Set();
  for(const [i,m] of memories.entries()){
    const scope=Object.hasOwn(COLORS,m.scope)?m.scope:'other',level=Object.hasOwn(LEVELS,m.level)?m.level:'';
    const original=String(m.subject??'').trim();
    const subject=original||LEVELS[level]||'未分类';
    const groupCategory=level?LEVELS[level]:SCOPE_NAMES.includes(subject)?'未分类':subject;
    const key=scope+'\u0000'+level+'\u0000'+subject;
    if(!map.has(key))map.set(key,{key,label:subject,subject:original,scope,category:groupCategory,color:COLORS[scope],nodes:[]});
    const baseId=String(m.id??'row-'+i),id=ids.has(baseId)?baseId+'-'+i:baseId;ids.add(id);
    const title=String(m.title||subject),importance=clamp(number(m.importance,1),0,4);
    const magnitude=random(id,'star-magnitude'),temperature=random(id,'star-temperature');
    const colorIndex=SCOPE_INDEX.get(scope),spectrum=temperature<.30?0:temperature<.77?1:2;
    const diffraction=importance>=3&&magnitude>.92&&random(id,'star-diffraction')<.33;
    map.get(key).nodes.push({id,content:String(m.content),hasMoreContent:m.hasMoreContent===true,hasOrigin:m.hasOrigin===true,
      title,subject,scope,category:groupCategory,importance,
      colorIndex,spectrum,diffraction,breathBand:Math.floor(random(id,'breath')*BREATH_PERIODS.length),
      starDiameter:9.6+importance*2.1+9.1*magnitude*magnitude,
      softHalo:diffraction||(oldNodes.get(id)?.softHalo??random(id,'soft-halo')<softHaloFraction),
      hits:Math.max(0,number(m.hits)),depth:clamp(number(m.depth),0,3),ts:Math.max(0,number(m.ts)),
      search:normalized(groupCategory+' '+subject+' '+title+' '+m.content)});
  }
  G.groups=[...map.values()].sort((a,b)=>a.key.localeCompare(b.key,'zh-CN'));
  G.nodes=[];G.edges=[];
  G.groups.forEach((g,index)=>{
    const y=1-2*(index+.5)/G.groups.length,r=Math.sqrt(Math.max(0,1-y*y)),theta=index*2.399963229728653,R=465+random(g.key,'radius')*60;
    const old=oldGroups.get(g.key);
    const latitude=random(g.key,'latitude')*1.64-.82;
    const longitude=random(g.key,'longitude')*Math.PI*2;
    const span=Math.sqrt(1-latitude*latitude)*R;
    const base=G.loaded
      ?{cx:Math.cos(longitude)*span,cy:latitude*R*.84,cz:Math.sin(longitude)*span}
      :{cx:Math.cos(theta)*r*R,cy:y*R*.84,cz:Math.sin(theta)*r*R};
    Object.assign(g,{index,cx:old?.cx??base.cx,cy:old?.cy??base.cy,cz:old?.cz??base.cz,
      spread:Math.min(98,19+Math.sqrt(g.nodes.length)*7),count:g.nodes.length});
    const representative=g.nodes.reduce((best,n)=>n.importance>best.importance||
      (n.importance===best.importance&&n.title.length>best.title.length)?n:best);
    const title=representative.title.trim();
    g.mapTitle=title.length>=7?title:[title,representative.content.replace(/\s+/g,' ').slice(0,18)].filter(Boolean).join(' · ');
    g.nodes.forEach(n=>{
      const angle=random(n.id,'angle')*Math.PI*2;
      const radius=g.spread*(.15+Math.sqrt(random(n.id,'distance'))*.9);
      const previous=oldNodes.get(n.id);
      const stable=old&&previous&&previous.scope===n.scope&&previous.subject===n.subject&&previous.category===n.category;
      Object.assign(n,{group:index,x:stable?(previous.fx??previous.x):g.cx+Math.cos(angle)*radius,
        y:stable?(previous.fy??previous.y):g.cy+(random(n.id,'height')-.5)*g.spread*.99,
        z:stable?(previous.fz??previous.z):g.cz+Math.sin(angle)*radius});
      if(G.loaded&&!previous&&!reduced)Object.assign(n,{bornAt:now,bx:g.cx,by:g.cy,bz:g.cz});
      G.nodes.push(n);
    });
  });
  const edgeKeys=new Set();
  for(const g of G.groups){
    // Bounded neighbors along the widest axes retain local links without
    // comparing every star to every other star in a growing constellation.
    const byX=g.nodes.slice().sort((a,b)=>a.x-b.x||a.id.localeCompare(b.id));
    const byZ=g.nodes.slice().sort((a,b)=>a.z-b.z||a.id.localeCompare(b.id));
    const zIndex=new Map(byZ.map((n,i)=>[n.id,i]));
    for(const [i,n] of byX.entries()){
      const j=zIndex.get(n.id);
      const pool=new Set([...byX.slice(Math.max(0,i-8),i+9),...byZ.slice(Math.max(0,j-8),j+9)]);
      pool.delete(n);
      const distance=x=>(n.x-x.x)**2+(n.y-x.y)**2+(n.z-x.z)**2;
      const closest=[...pool].sort((a,b)=>distance(a)-distance(b)).slice(0,2);
      for(const peer of closest){const key=[n.id,peer.id].sort().join('\u0000');if(!edgeKeys.has(key)){edgeKeys.add(key);G.edges.push({a:n.id,b:peer.id,group:g.key,bend:((hash(n.id+peer.id)%100)/100-.5)*12});}}
    }
  }
  // BURST_V1：星辰从聚拢状态扩散到各自位置（每次首次载入跑一次，约 1.8 秒）
  if(!G.loaded&&!reduced) {
    for (const n of G.nodes) {
      n.fx = n.x; n.fy = n.y; n.fz = n.z;
      // 出生点：贴着"离它最近的那个核心"（主人 / 伙伴 / 电脑），三颗核在中间聚成一团
      const cores = G.coreBodies && G.coreBodies.length ? G.coreBodies : [{ x: 0, y: 0, z: 0 }];
      let best = cores[0], bestD = Infinity;
      for (const c of cores) {
        const d = (n.x - c.x) ** 2 + (n.y - c.y) ** 2 + (n.z - c.z) ** 2;
        if (d < bestD) { bestD = d; best = c; }
      }
      const jitter = 6 + random(n.id, 'birth') * 14;
      const th = random(n.id, 'birthAngle') * Math.PI * 2;
      n.bx = best.x + Math.cos(th) * jitter;
      n.by = best.y + (random(n.id, 'birthY') - .5) * jitter;
      n.bz = best.z + Math.sin(th) * jitter;
    }
    G.burstT0 = now;
    G.bursting = true;
  }
  G.byId=new Map(G.nodes.map(n=>[n.id,n]));
  edgesByNode=new Map();edgesByGroup=new Map();edgePlan=null;
  for(const edge of G.edges){
    edge.from=G.byId.get(edge.a);edge.to=G.byId.get(edge.b);
    for(const [index,key] of [[edgesByNode,edge.a],[edgesByNode,edge.b],[edgesByGroup,edge.group]]){
      if(!index.has(key))index.set(key,[]);
      index.get(key).push(edge);
    }
  }
  if(G.selected&&!G.byId.has(G.selected))closePanel();
  if(G.selectedGroup&&!G.groups.some(g=>g.key===G.selectedGroup))closePanel();
  fillCategories();updateFilters(false);return true;
}
function fillCategories(){
  const select=$('category'),counts=new Map();
  for(const n of G.nodes)counts.set(n.category,(counts.get(n.category)||0)+1);
  select.replaceChildren(create('option','全部主题'));
  select.options[0].value='';
  for(const [label,count] of [...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],'zh-CN'))){
    const option=create('option',label+' · '+count);option.value=label;select.append(option);
  }
  if(!counts.has(category))category='';
  select.value=category;select.hidden=counts.size<2;
}
function updateFilters(resetLimit=true){
  if(resetLimit){G.listLimit=40;G.labelTime=0;G.labelLayout.clear();}
  const terms=normalized(G.query).trim().split(/\s+/).filter(Boolean);
  G.visible=G.nodes.filter(n=>(G.scope==='all'||n.scope===G.scope)&&(!category||n.category===category)&&
    (searchIds?.has(n.id)||terms.every(term=>n.search.includes(term))));
  G.visibleIds=new Set(G.visible.map(n=>n.id));
  if(G.selected&&!G.visibleIds.has(G.selected)||G.selectedGroup&&!G.visible.some(n=>G.groups[n.group]?.key===G.selectedGroup))closePanel();
  const counts={all:G.nodes.length,owner:0,friend:0,group:0,self:0,other:0};for(const n of G.nodes)counts[n.scope]++;
  for(const [scope,count] of Object.entries(counts)){if($('count-'+scope))$('count-'+scope).textContent=count;}
  document.querySelectorAll('[data-scope]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.scope===G.scope)));
  $('clearSearch').hidden=!G.query;
  $('sub').textContent=G.loaded||G.nodes.length?G.groups.length+' 个星座团 · '+G.visible.length+' / '+G.raw+' 条记忆'+(G.total>G.raw?' · 库中 '+G.total+' 条':''):'正在点亮记忆…';
  $('rail').hidden=!(G.showList||G.query||category||G.scope!=='all');
  document.body.dataset.rail=String(!$('rail').hidden);
  $('listButton').setAttribute('aria-pressed',String(G.showList));
  $('resultLabel').textContent=G.recentStars?'最近收藏':(G.query?'搜索结果':'当前分类')+' · '+G.visible.length+' 条';
  renderResults();
  if(G.loaded){$('message').hidden=G.visible.length>0;if(!G.visible.length)message(G.nodes.length?'没有匹配的记忆':'星海还很安静',G.nodes.length?'试试其他关键词，或切回“全部”。':'新记忆出现后，会在这里点亮。');}
  hitProjection=-1;G.projs.length=0;clearHover();mark();
}
const resultButtons=new Map();
let activeResult=null,sortedVisible=null,memoryOrder=[];
function highlightResult(){
  activeResult?.classList.remove('active');
  activeResult=resultButtons.get(G.selected);
  activeResult?.classList.add('active');
}
function renderResults(){
  const list=$('results'),sorted=G.recentStars?orderedMemories().filter(node=>node.hasOrigin):orderedMemories();
  list.replaceChildren();resultButtons.clear();activeResult=null;
  for(const n of sorted.slice(0,G.listLimit)){
    const button=create('button',undefined,'result');
    resultButtons.set(n.id,button);button.type='button';
    button.append(create('strong',n.subject+' · '+NAMES[n.scope]),
      create('p',n.content.slice(0,105)+(n.content.length>105?'…':'')),create('small',date(n.ts)));
    button.addEventListener('click',()=>selectNode(n.id));list.append(button);
  }
  highlightResult();
  if(!sorted.length)list.append(create('div',G.recentStars?'这里还没有收藏。聊天时点消息旁的 ☆，就能从这里找回原话。':'没有匹配结果。','empty'));
  if(sorted.length>G.listLimit){
    const more=create('button','再显示 40 条','list-more');
    more.onclick=()=>{G.listLimit+=40;renderResults();};list.append(more);
  }
  if(G.total>G.raw)list.append(create('div','搜索仅覆盖当前载入的 '+G.raw+' 条记忆。','empty'));
}
function resetPanelLayout(){
  const panel=$('panel');
  closingCard=null;cardBounds=null;panel.inert=false;
  panel.classList.remove('anchored','open');panel.style.cssText='';
  $('panelLink').classList.remove('closing');
  $('panelLink').setAttribute('hidden','');
}
function hideDetailCard(){
  const panel=$('panel');
  if(panel.hidden||closingCard)return;
  const center=viewCenter();
  if(!reduced&&ctx&&panel.classList.contains('anchored')){
    closingCard={id:G.selected,until:performance.now()+220};
    panel.inert=true;panel.classList.remove('open');$('panelLink').classList.add('closing');
  }else{panel.hidden=true;resetPanelLayout();}
  document.body.dataset.panel='false';
  const after=viewCenter();G.panX+=center.x-after.x;G.panY+=center.y-after.y;
}
function finishCardExit(){
  if(!closingCard)return;
  $('panel').hidden=true;resetPanelLayout();
}
function closePanel(){cancelArticle();closeAndRestore();}
function field(title,text){const section=create('section',undefined,'field');section.append(create('h3',title),create('p',text));return section;}
function revealPanel(){rememberView();clearHover();$('panel').hidden=false;document.body.dataset.panel='true';mark();}
function cardSpace(){
  const mobile=W<=760;
  const ceiling=sceneTools.getBoundingClientRect().bottom+12,floor=sceneControls.getBoundingClientRect().top-16;
  const height=Math.round(Math.max(68,Math.min(mobile?H*.46:H*.54,490,floor-ceiling)));
  return {ceiling,floor,height};
}
function focusHeight(centerY){
  const {ceiling,floor,height}=cardSpace();
  return Math.min(centerY,Math.max(ceiling,floor-height-34));
}
function anchorPanelTo(star,scope){
  const panel=$('panel'),mobile=W<=760;
  const {ceiling,floor,height:maxHeight}=cardSpace();
  const width=mobile?W-26:Math.min(370,W-36);
  const left=mobile?13:Math.round(clamp(star.x-width/2,18,W-width-18));
  const color=COLORS[scope]||COLORS.other;
  panel.classList.add('anchored');
  panel.style.width=width+'px';panel.style.left=left+'px';
  panel.style.maxHeight=maxHeight+'px';panel.style.setProperty('--card-color',color);
  if(mobile){
    panel.style.top='auto';panel.style.bottom=Math.max(0,H-floor)+'px';
  }else{
    panel.style.bottom='auto';
    panel.style.top=Math.round(clamp(star.y+34,ceiling,Math.max(ceiling,floor-maxHeight)))+'px';
  }
  const link=$('panelLink');
  link.querySelector('path').setAttribute('stroke',color);
  cardBounds=null;syncPanelLink(star);
  if(!panel.classList.contains('open'))panel.classList.add('open');
}
function syncPanelLink(star){
  const panel=$('panel'),link=$('panelLink');
  if(panel.hidden||!panel.classList.contains('anchored')||!star){link.setAttribute('hidden','');return;}
  if(!cardBounds||!layoutObserver)cardBounds={x:panel.offsetLeft,top:panel.offsetTop,w:panel.offsetWidth,h:panel.offsetHeight};
  const {x,top,w,h}=cardBounds,bottom=top+h;
  const endX=clamp(star.x,x+22,x+w-22),endY=star.y<top?top:bottom;
  const obscured=star.x>=x&&star.x<=x+w&&star.y>=top&&star.y<=bottom;
  const hide=obscured||star.x<0||star.x>W||star.y<0||star.y>H;
  link.toggleAttribute('hidden',hide);
  if(hide)return;
  const bend=(star.y+endY)/2;
  const curve=link.querySelector('path');
  const d='M '+star.x.toFixed(1)+' '+star.y.toFixed(1)+' Q '+star.x.toFixed(1)+' '+bend.toFixed(1)+' '+endX.toFixed(1)+' '+endY;
  if(curve.getAttribute('d')!==d){
    panel.style.setProperty('--card-origin',(endX-x)+'px');
    curve.setAttribute('d',d);
  }
}
function focusPoint(n){setAuto(false);G.panX=0;G.panY=0;const p=project(n.x,n.y,n.z),center=viewCenter();G.panX=center.x-p.x;G.panY=center.y-p.y;mark();}
function cancelArticle(){articleRequest?.abort();articleRequest=null;articleVersion++;}
function fillNodePanel(n){
  cancelArticle();G.selected=n.id;G.selectedGroup=null;revealPanel();
  $('panelType').textContent=NAMES[n.scope]+' · '+n.category;
  $('panelTitle').textContent=n.title;
  $('panelMeta').textContent=date(n.ts)+' · 重要度 '+n.importance+'/4 · 被想起 '+n.hits+' 次';
  const content=$('panelContent'),body=create('div',n.content+(n.hasMoreContent?'…':''),'body');
  const actions=create('div');actions.style.cssText='display:flex;gap:6px;flex-wrap:wrap';
  content.replaceChildren(body,actions);memoryActions.show(actions,n);addMemoryNavigation(content,n);
  const group=G.groups[n.group];
  const button=create('button','浏览这个星座的 '+group.count+' 条记忆','jump');
  button.onclick=()=>selectGroup(group.key);content.append(button);highlightResult();mark();
  if(!n.hasMoreContent||!catalog)return;
  const status=create('p','正在读取全文…','mini');body.after(status);
  const version=articleVersion,controller=new AbortController();articleRequest=controller;
  const timeout=setTimeout(()=>controller.abort(),10000);
  request(api('/api/starmap/memory?id='+encodeURIComponent(n.id)),controller.signal).then(data=>{
    if(version!==articleVersion||G.selected!==n.id)return;
    if(typeof data.memory?.content!=='string')throw Error('全文暂不可读');
    body.textContent=data.memory.content;status.remove();
    memoryActions.show(actions,{...n,content:data.memory.content,hasMoreContent:false});
  }).catch(()=>{
    if(version!==articleVersion||G.selected!==n.id)return;
    status.textContent='暂时无法获取全文。';
    const retry=create('button','重新读取全文','jump');retry.onclick=()=>fillNodePanel(n);status.append(retry);
  }).finally(()=>{clearTimeout(timeout);if(articleRequest===controller)articleRequest=null;});
}
function selectedEdges(id){return (edgesByNode.get(id)||[]).filter(edge=>G.visibleIds.has(edge.a)&&G.visibleIds.has(edge.b));}
function completeEntry(n){
  entry=null;finishCardExit();
  $('panel').classList.add('anchored');
  fillNodePanel(n);
  const sp=project(n.x,n.y,n.z);
  anchorPanelTo(sp,n.scope);
  const edges=selectedEdges(n.id);
  silk=!reduced&&edges.length?{id:n.id,started:performance.now(),edges:new Map(edges.map((edge,index)=>[edge,index])),fullAt:(edges.length-1)*ENTRY.stagger+ENTRY.grow}:null;
  mark();
}
function cameraPose(){return {rotX:G.rotX,rotY:G.rotY,zoom:G.zoom,cam:G.cam,panX:G.panX,panY:G.panY};}
function stepEntry(now,dt){
  if(closingCard&&(reduced||now>=closingCard.until))finishCardExit();
  if(silk&&now-silk.started>=silk.fullAt+ENTRY.hold+ENTRY.fade)silk=null;
  if(!entry)return;
  const flight=entry,{from,to}=flight;
  // Consume visible frame time. A stalled frame or a background pause must not skip the flight.
  const elapsed=Math.min(Math.max(now-flight.last,0),Math.min(50,dt===undefined?50:dt*1000));
  flight.last=now;flight.elapsed+=elapsed;
  const t=reduced||!ctx?1:Math.min(1,flight.elapsed/flight.duration);
  const ease=t*t*(3-2*t);
  const mix=(a,b)=>t===1?b:a+(b-a)*ease;
  G.zoom=t===1?to.zoom:from.zoom*Math.pow(to.zoom/from.zoom,ease);
  G.cam=mix(from.cam,to.cam);
  if(flight.returning){
    G.panX=mix(from.panX,to.panX);G.panY=mix(from.panY,to.panY);
    G.rotX=mix(from.rotX,to.rotX);G.rotY=mix(from.rotY,to.rotY);
    if(t===1){entry=null;G.returnView=null;setAuto(!reduced&&to.autoRot);}
    return;
  }
  const n=G.byId.get(flight.id);
  if(!n||!G.visibleIds.has(n.id)){closePanel();return;}
  const center=viewCenter(),p=project(n.x,n.y,n.z);
  G.panX+=center.x+mix(flight.startX,0)-p.x;
  G.panY+=center.y+mix(flight.startY,flight.endY)-p.y;
  if(t===1)completeEntry(n);
}
function selectNode(id,focusCamera=true){
  const n=G.byId.get(String(id));if(!n)return;
  if(focusCamera&&G.selected===n.id&&(entry?.id===n.id||(!$('panel').hidden&&!closingCard)))return;
  if(entityRequest)entityRequest.abort();entityVersion++;
  if(!focusCamera){if(entry?.id===n.id){mark();return;}fillNodePanel(n);return;}
  cancelArticle();cancelEntry(true);rememberView();setAuto(false);hideDetailCard();clearHover();
  G.selected=n.id;G.selectedGroup=null;highlightResult();
  const overview=G.returnView,from=cameraPose(),start=project(n.x,n.y,n.z),center=viewCenter();
  const focusY=focusHeight(center.y);
  const to={zoom:Math.min(8,overview.zoom*4.2),cam:Math.max(240,overview.cam*.72)};
  const now=performance.now();
  entry={id:n.id,from,to,startX:start.x-center.x,startY:start.y-center.y,endY:focusY-center.y,
    elapsed:0,last:now,duration:ENTRY.focus};
  if(reduced||!ctx)stepEntry(performance.now());mark();
}
async function selectGroup(key){
  const g=G.groups.find(x=>x.key===key);if(!g)return;
  cancelEntry(true);cancelArticle();resetPanelLayout();
  if(entityRequest)entityRequest.abort();entityRequest=new AbortController();const version=++entityVersion;
  G.selected=null;G.selectedGroup=key;highlightResult();revealPanel();$('panelType').textContent=NAMES[g.scope]+' · 星座档案';$('panelTitle').textContent=g.label;$('panelMeta').textContent=g.count+' 条记忆 · 正在读取档案…';
  const content=$('panelContent'),fields=create('div'),memories=create('div');content.replaceChildren(fields,memories);fields.append(field('星座档案','正在读取…'));
  memories.append(create('h3','这个星座的记忆'));
  for(const n of g.nodes.slice().sort((a,b)=>b.ts-a.ts).slice(0,30)){const button=create('button',undefined,'result');button.append(create('p',n.content.slice(0,100)+(n.content.length>100?'…':'')),create('small',date(n.ts)));button.onclick=()=>selectNode(n.id);memories.append(button);}
  if(g.nodes.length>30)memories.append(create('p','列表显示最近 30 条；左上角搜索可以继续查找。','mini'));
  focusPoint({x:g.cx,y:g.cy,z:g.cz});
  const controller=entityRequest,timeout=setTimeout(()=>controller.abort(),12000);
  try{
    let data;
    if(window.__STARMAP_PREVIEW)data={ok:true,entity:{facts:'这是演示星座档案。真实内容会使用原来的星图接口读取。',recent:'搜索、分类、定位与全文阅读均可试用。',judgment:'星空保留了原来的三颗核心，辅助线默认只在聚焦时出现。'}};
    else data=await request(api('/api/starmap/entities?scope='+encodeURIComponent(g.scope)+'&name='+encodeURIComponent(g.subject||g.label)),controller.signal);
    if(version!==entityVersion)return;
    const e=data.entity||{};fields.replaceChildren(field('事实',String(e.facts||'还没有单独整理。')),field('最近动态',String(e.recent||'暂无记录。')),field('她的判断',String(e.judgment||'还没有写下判断。')));$('panelMeta').textContent=g.count+' 条记忆 · 档案已同步';
  }catch(error){if(version!==entityVersion)return;fields.replaceChildren(field('星座档案',error.name==='AbortError'?'档案读取超时，下面的记忆仍可浏览。':'暂时没有可读取的独立档案；下面的记忆仍可浏览。'));$('panelMeta').textContent=g.count+' 条记忆';}
  finally{clearTimeout(timeout);if(entityRequest===controller)entityRequest=null;}
}
// A fixed shuffled order keeps each label on screen for a readable dwell, rather than randomizing per frame.
function labelState(items,time=G.labelTime){
  const budget=W<=760?2:W<=1180?3:4,visible=new Set(items.map(item=>item.g.key));
  const pins=new Set();
  if(G.selectedGroup&&visible.has(G.selectedGroup))pins.add(G.selectedGroup);
  const selected=G.selected&&G.byId.get(G.selected);if(selected&&visible.has(G.groups[selected.group]?.key))pins.add(G.groups[selected.group].key);
  if(G.hover){const group=G.hover.type==='group'?G.hover.id:G.groups[G.byId.get(G.hover.id)?.group]?.key;if(visible.has(group))pins.add(group);}
  const state=new Map([...pins].map(key=>[key,{alpha:1,pinned:true}]));
  if(G.labelMode==='all'){for(const item of items)if(!state.has(item.g.key))state.set(item.g.key,{alpha:1,pinned:false});return state;}
  if(G.labelMode==='focus')return state;
  if(labelOrderKey!==G.visible){
    labelOrderKey=G.visible;
    labelOrder=G.groups.filter(g=>visibleCounts?.has(g.index)).map(g=>({g,rank:random(g.key,'label-order')})).sort((a,b)=>a.rank-b.rank).map(({g})=>g);
  }
  const order=labelOrder.filter(g=>visible.has(g.key)&&!pins.has(g.key));
  if(!order.length)return state;
  const count=Math.min(Math.max(0,budget-pins.size),order.length);
  // With only a few matching constellations, there is nothing to rotate out of view.
  if(order.length<=count||reduced){for(const g of order.slice(0,count))state.set(g.key,{alpha:1,pinned:false});return state;}
  for(let slot=0;slot<count;slot++){
    const shifted=Math.max(0,time)+slot*2.2+1.25,cycle=Math.floor(shifted/11),phase=shifted%11;
    const g=order[(cycle*count+slot)%order.length];
    const fadeIn=clamp(phase/1.2,0,1),fadeOut=clamp((11-phase)/1.2,0,1);
    const amount=Math.min(fadeIn,fadeOut),alpha=amount*amount*(3-2*amount);
    if(alpha>.025&&!state.has(g.key))state.set(g.key,{alpha,pinned:false});
  }
  return state;
}
function labelsAnimate(){return !reduced&&G.labelMode==='ambient'&&!drag&&G.visible.length>0;}
function setLabelMode(mode){
  if(!['ambient','all','focus'].includes(mode))return;
  G.labelMode=mode;G.labelTime=0;G.labelLayout.clear();
  $('btnLabels').textContent='标签：'+({ambient:'漫游',all:'全部',focus:'聚焦'})[mode];
  $('btnLabels').setAttribute('aria-label','标签显示：'+({ambient:'少量随机浮现',all:'全部显示',focus:'仅鼠标指向或选中的星座'})[mode]);
  saveViewSettings();mark();
}
const viewSettingsKey='whale.starmap.view.v2';
function applyFrameRate(value){
  const next=['30','60','120','144'].includes(String(value))?String(value):'auto';
  $('frameRate').value=next;
  if(next===G.frameRate)return;
  G.frameRate=next;nextDrawAt=0;mark();
}
function saveViewSettings(){try{localStorage.setItem(viewSettingsKey,JSON.stringify({labels:G.labelMode,quality:G.quality,lines:G.lines,frameRate:G.frameRate}));}catch{}}
function restoreViewSettings(){
  try{const saved=JSON.parse(localStorage.getItem(viewSettingsKey)||'{}');
    if(['low','balanced','high'].includes(saved.quality)){G.quality=saved.quality;$('quality').value=saved.quality;}
    applyFrameRate(saved.frameRate);
    if(['focus','all','off'].includes(saved.lines)){G.lines=saved.lines;$('btnLines').textContent='辅助线：'+({focus:'聚焦',all:'全部',off:'关闭'})[G.lines];}
    if(['ambient','all','focus'].includes(saved.labels))G.labelMode=saved.labels;
  }catch{}
  setLabelMode(G.labelMode);
}
addEventListener('storage',event=>{
  if(event.key!==viewSettingsKey&&event.key!==null)return;
  try{applyFrameRate(JSON.parse(localStorage.getItem(viewSettingsKey))?.frameRate);}catch{applyFrameRate('auto');}
});
function rememberView(){if(!G.returnView)G.returnView={...cameraPose(),autoRot:G.autoRot};}
function orderedMemories(){
  if(sortedVisible!==G.visible){
    sortedVisible=G.visible;
    memoryOrder=G.visible.slice().sort((a,b)=>b.ts-a.ts||b.importance-a.importance||a.id.localeCompare(b.id));
  }
  return memoryOrder;
}
function addMemoryNavigation(content,n){
  const rows=orderedMemories(),index=rows.findIndex(row=>row.id===n.id);
  if(index<0||rows.length<2)return;
  const nav=create('div',undefined,'memory-nav'),previous=create('button','← 上一条'),position=create('span',(index+1)+' / '+rows.length),next=create('button','下一条 →');
  previous.disabled=index===0;next.disabled=index===rows.length-1;
  previous.onclick=()=>stepMemory(-1);next.onclick=()=>stepMemory(1);nav.append(previous,position,next);content.append(nav);
}
function stepMemory(direction){const rows=orderedMemories(),index=rows.findIndex(n=>n.id===G.selected),next=rows[index+direction];if(index>=0&&next)selectNode(next.id);}
function closeAndRestore(){
  if(entry?.returning)return;
  cancelEntry();hideDetailCard();
  const saved=G.returnView;G.selected=null;G.selectedGroup=null;
  if(entityRequest)entityRequest.abort();entityVersion++;
  if(saved){
    setAuto(false);
    entry={returning:true,from:cameraPose(),to:saved,last:performance.now(),elapsed:0,duration:ENTRY.returnMs};
    if(reduced||!ctx)stepEntry(performance.now());
  }
  highlightResult();mark();
}

function resetThreeBody(){
  const radius=72;
  // CORE_SPLIT_V1：三核先叠在正中（像一颗大核），随后分开，分开之后再长出丝线
  const targets=[
    {name:'主人',color:'#f0cf9c',tx:-radius,ty:0,tz:0},
    {name:"cetvia:profile-companion",color:'#b2dbff',tx:radius*.5,ty:0,tz:radius*.8660254},
    {name:'电脑',color:'#d6bcf3',tx:radius*.5,ty:0,tz:-radius*.8660254},
  ];
  G.coreBodies=targets.map((d,i)=>({name:d.name,color:d.color,
    x:0,y:0,z:0,tx:d.tx,ty:d.ty,tz:d.tz,vx:0,vy:0,vz:0,seed:i*2.094}));
  G.coreSplit={t0:performance.now(),dur:1700};
  G.coreSplitDoneAt=0;
  G.coreClock=0;
}
function stepThreeBody(dt){
  if(!G.coreBodies)resetThreeBody();
  if(G.coreSplit){
    let st=reduced?1:(performance.now()-G.coreSplit.t0)/G.coreSplit.dur;
    if(st>=1){st=1;G.coreSplit=null;G.coreSplitDoneAt=performance.now();}
    const kk=1-Math.pow(1-st,3), spin=(1-kk)*1.15, ca=Math.cos(spin), sa=Math.sin(spin);
    for(const b of G.coreBodies){
      const ix=(b.tx||0)*kk, iy=(b.ty||0)*kk, iz=(b.tz||0)*kk;
      b.x=ix*ca-iz*sa; b.y=iy; b.z=ix*sa+iz*ca;
      b.vx=b.vy=b.vz=0;
    }
    if(G.coreSplit) return;   // 分裂没完成，不跑物理
  }
  const elapsed=clamp(Number(dt)||0,0,.12),steps=Math.max(1,Math.ceil(elapsed/.018)),step=elapsed/steps;
  // Preserve the original 60 Hz damping and boundary force per second at any frame rate.
  const damping=Math.pow(.9994,step*60);
  for(let tick=0;tick<steps;tick++){
    const accelerations=G.coreBodies.map(()=>({x:0,y:0,z:0}));
    for(let i=0;i<G.coreBodies.length;i++)for(let j=i+1;j<G.coreBodies.length;j++){
      const a=G.coreBodies[i],b=G.coreBodies[j],dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z;
      const distanceSquared=dx*dx+dy*dy+dz*dz+18*18,distance=Math.sqrt(distanceSquared),force=2200/(distanceSquared*distance);
      accelerations[i].x+=dx*force;accelerations[i].y+=dy*force;accelerations[i].z+=dz*force;
      accelerations[j].x-=dx*force;accelerations[j].y-=dy*force;accelerations[j].z-=dz*force;
    }
    for(let i=0;i<G.coreBodies.length;i++){
      const body=G.coreBodies[i],acc=accelerations[i];
      body.vx+=acc.x*step;body.vy+=acc.y*step;body.vz+=acc.z*step;
      const radius=Math.hypot(body.x,body.y,body.z);
      if(radius>132){const restore=(radius-132)*.36*step;body.vx-=body.x/radius*restore;body.vy-=body.y/radius*restore;body.vz-=body.z/radius*restore;}
      body.vx*=damping;body.vy*=damping;body.vz*=damping;
      body.x+=body.vx*step;body.y+=body.vy*step;body.z+=body.vz*step;
    }
    G.coreClock+=step;
  }
  // A tiny shared vertical wobble adds depth without breaking the orbital plane.
  for(let i=0;i<G.coreBodies.length;i++)G.coreBodies[i].y=Math.sin(G.coreClock*.72+i*2.094)*5;
}

function sprite(color,kind='mist'){
  const key=color+':'+kind;if(sprites.has(key))return sprites.get(key);
  const size=kind==='mist'?128:64,c=document.createElement('canvas');c.width=c.height=size;
  const x=c.getContext('2d'),h=size/2,gradient=x.createRadialGradient(h,h,0,h,h,h);
  if(kind==='haze'){
    gradient.addColorStop(0,color+'a8');gradient.addColorStop(.32,color+'50');
    gradient.addColorStop(.68,color+'15');gradient.addColorStop(1,color+'00');
  }else if(kind==='star'){
    gradient.addColorStop(0,'#ffffff');gradient.addColorStop(.082,'#f7fbff');
    gradient.addColorStop(.14,color+'ee');gradient.addColorStop(.23,color+'50');
    gradient.addColorStop(.48,color+'13');gradient.addColorStop(1,color+'00');
  }else{
    gradient.addColorStop(0,'#ffffff');gradient.addColorStop(.018,'#f7fbff');
    gradient.addColorStop(.055,color+'ef');gradient.addColorStop(.11,color+'85');
    gradient.addColorStop(.24,color+'30');gradient.addColorStop(.53,color+'0c');gradient.addColorStop(1,color+'00');
  }
  x.fillStyle=gradient;x.fillRect(0,0,size,size);sprites.set(key,c);return c;
}
function paintMemoryStar(color,spectrum,diffraction){
  const canvas=document.createElement('canvas'),size=64,center=size/2;
  canvas.width=canvas.height=size;
  const ink=canvas.getContext('2d');
  const gradient=ink.createRadialGradient(center,center,0,center,center,center);
  gradient.addColorStop(0,spectrum.core);
  gradient.addColorStop(.075,spectrum.core);
  gradient.addColorStop(.16,spectrum.light+'d9');
  gradient.addColorStop(.23,spectrum.light+'69');
  gradient.addColorStop(.34,color+'33');
  gradient.addColorStop(.57,color+'0d');
  gradient.addColorStop(.80,color+'03');
  gradient.addColorStop(1,color+'00');
  ink.fillStyle=gradient;
  ink.fillRect(0,0,size,size);
  if(diffraction){
    ink.translate(center,center);
    ink.rotate(Math.PI*.078);
    for(const length of [27,16]){
      // A feathered taper renders as a soft spike even when the star is small.
      const spike=ink.createLinearGradient(-length,0,length,0);
      spike.addColorStop(0,spectrum.light+'00');
      spike.addColorStop(.33,spectrum.light+'36');
      spike.addColorStop(.5,spectrum.core+'a8');
      spike.addColorStop(.67,spectrum.light+'36');
      spike.addColorStop(1,spectrum.light+'00');
      ink.fillStyle=spike;
      ink.beginPath();
      ink.moveTo(-length,0);
      ink.lineTo(0,-1.7);
      ink.lineTo(length,0);
      ink.lineTo(0,1.7);
      ink.closePath();
      ink.fill();
      ink.rotate(Math.PI/2);
    }
  }
  return canvas;
}
function filterMemoryStar(original,size){
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=size;
  const ink=canvas.getContext('2d');
  ink.imageSmoothingQuality='high';
  ink.drawImage(original,0,0,size,size);
  return canvas;
}
function glow(x,y,size,color,alpha=1,kind='mist'){ctx.globalAlpha=alpha;ctx.drawImage(sprite(color,kind),x-size/2,y-size/2,size,size);}
function syncWorkshopMotion(){
  if(!workshopReady)return;
  const paused=Boolean(reduced||document.hidden||!sceneOnscreen||G.suspended);
  if(paused===workshopPaused)return;
  workshopPaused=paused;
  workshopFrame.contentWindow.postMessage({type:'cetvia:wallpaper',action:paused?'pause':'resume'},'*');
}
if(workshopFrame){
  const poster=$('workshopPoster');
  let failed=false;
  function showFallback(){
    if(workshopReady)return;
    failed=true;
    if(poster&&!poster.hidden)return;
    skyPhoto.src=skyPhoto.dataset.fallback;
    delete document.body.dataset.workshop;
  }
  if(poster){
    const posterError=()=>{poster.hidden=true;if(failed)showFallback();};
    poster.addEventListener('error',posterError,{once:true});
    if(poster.complete&&!poster.naturalWidth)posterError();
  }
  // The bundled scene announces its first drawn frame within its own 10 s
  // startup window. Keep the original still image if animation is unavailable.
  const readyTimeout=setTimeout(showFallback,15000);
  workshopFrame.addEventListener('error',showFallback,{once:true});
  addEventListener('message',event=>{
    if(event.source!==workshopFrame.contentWindow||event.origin!=='null'||
       event.data?.type!=='cetvia:wallpaper'||event.data.action!=='ready')return;
    clearTimeout(readyTimeout);
    workshopReady=true;
    document.body.dataset.workshopReady='';
    syncWorkshopMotion();
  });
  workshopFrame.src=workshopFrame.dataset.src;
}
// Move the fallback photograph as one distant plane, independent of the 3-D projection.
function background(){
  if(workshopReady){
    if(!workshopPaused&&hoverPointer&&hoverPointer!==workshopPointer){
      workshopPointer=hoverPointer;
      workshopFrame.contentWindow.postMessage({type:'cetvia:wallpaper',action:'pointer',
        clientX:workshopPointer.x,clientY:workshopPointer.y},'*');
    }
    return;
  }
  if(!skyPhoto.hasAttribute('src'))return;
  const t=G.sceneTime;
  let transform='none';
  if(!reduced){
    const driftX=.014*Math.sin(t*.115),driftY=.008*Math.sin(t*.084+.5);
    const turnX=.005*Math.sin(G.rotY-ORBIT_VIEW.rotY),turnY=.004*Math.sin(G.rotX-ORBIT_VIEW.rotX);
    const x=W*(driftX+turnX+.005*Math.tanh(G.panX/Math.max(1,W*.4)));
    const y=H*(driftY+turnY+.004*Math.tanh(G.panY/Math.max(1,H*.4)));
    const scale=1+.012*(1-Math.cos(t*.071));
    transform='translate3d('+x.toFixed(2)+'px,'+y.toFixed(2)+'px,0) scale('+scale.toFixed(5)+')';
  }
  if(transform!==skyTransform){skyPhoto.style.transform=transform;skyTransform=transform;}
}
function roundedRect(x,y,w,h,r){
  r=Math.min(r,w/2,h/2);ctx.beginPath();ctx.moveTo(x+r,y);ctx.lineTo(x+w-r,y);ctx.quadraticCurveTo(x+w,y,x+w,y+r);ctx.lineTo(x+w,y+h-r);ctx.quadraticCurveTo(x+w,y+h,x+w-r,y+h);ctx.lineTo(x+r,y+h);ctx.quadraticCurveTo(x,y+h,x,y+h-r);ctx.lineTo(x,y+r);ctx.quadraticCurveTo(x,y,x+r,y);ctx.closePath();
}
function drawCore(core,index,p){
  const breath=.5+.5*Math.sin(G.sceneTime*.30+index*1.7),color=core.color;
  ctx.globalCompositeOperation='screen';
  glow(p.x,p.y,108,color,.28+.03*breath);glow(p.x,p.y,57,color,.57+.03*breath);
  glow(p.x,p.y,22,color,.89,'star');
  const length=core.name==="cetvia:profile-companion"?21:17;
  for(let axis=0;axis<2;axis++){
    ctx.save();ctx.translate(p.x,p.y);ctx.rotate(axis*Math.PI/2+.16);const gradient=ctx.createLinearGradient(-length,0,length,0);gradient.addColorStop(0,color+'00');gradient.addColorStop(.42,color+'35');gradient.addColorStop(.5,'#f7fbffdf');gradient.addColorStop(.58,color+'35');gradient.addColorStop(1,color+'00');ctx.strokeStyle=gradient;ctx.globalAlpha=.74;ctx.lineWidth=axis===0? .7:.5;ctx.beginPath();ctx.moveTo(-length,0);ctx.lineTo(length,0);ctx.stroke();ctx.restore();
  }
  ctx.globalCompositeOperation='source-over';ctx.globalAlpha=.96;ctx.fillStyle='#f5f9ff';ctx.beginPath();ctx.arc(p.x,p.y,1.65,0,Math.PI*2);ctx.fill();
  ctx.font='10px "Microsoft YaHei",sans-serif';ctx.textAlign='center';ctx.fillStyle=color;ctx.globalAlpha=.78;ctx.fillText(core.name==="cetvia:profile-companion"?${nameJs}:core.name,p.x,p.y+31);
  return{x:p.x-20,y:p.y+18,w:40,h:20};
}
function sceneProjection(viewport){
  const x0=(viewport.left+viewport.right)/2+G.panX,y0=(viewport.top+viewport.bottom)/2+G.panY;
  const {rotX,rotY,cam,zoom}=G;
  // Size participates in the key because both projected layers cull to the canvas.
  if(cameraView&&cameraView.x0===x0&&cameraView.y0===y0&&cameraView.rotX===rotX&&cameraView.rotY===rotY&&
    cameraView.cam===cam&&cameraView.zoom===zoom&&cameraView.width===W&&cameraView.height===H)return cameraView.project;
  const cx=Math.cos(rotX),sx=Math.sin(rotX),cy=Math.cos(rotY),sy=Math.sin(rotY);
  const project=(x,y,z,point={})=>{
    const horizontal=x*cy-z*sy,forward=x*sy+z*cy;
    const depth=y*sx+forward*cx,scale=1100/(1100+depth+cam);
    point.x=x0+horizontal*scale*zoom;
    point.y=y0+(y*cx-forward*sx)*scale*zoom;
    point.s=scale;
    point.z=depth;
    return point;
  };
  cameraView={x0,y0,rotX,rotY,cam,zoom,width:W,height:H,project};
  return project;
}
function withinView(p,margin){return p.x>=-margin&&p.x<=W+margin&&p.y>=-margin&&p.y<=H+margin;}
function createGalaxyDust(){
  const faint=[],bright=[];
  for(let i=0;i<880;i++){
    const lane=random(i,'dust-lane'),radius=15+540*Math.pow(random(i,'dust-distance'),1.44);
    const noise=(random(i,'dust-spread-a')+random(i,'dust-spread-b')-1)*(.88-.35*radius/555);
    const angle=.36+radius*.0074+(i%3)*Math.PI*2/3+noise+(lane>.81?(lane-.81)*12:0);
    const height=(random(i,'dust-height-a')+random(i,'dust-height-b')-1)*(37-19*radius/555);
    const light=random(i,'dust-light'),width=.5+.78*light;
    (light>.82?bright:faint).push({index:i,x:radius*Math.cos(angle),y:height,z:radius*Math.sin(angle),width});
  }
  return{faint,bright};
}
function traceDust(path,stars,count,projectStar,bright){
  const p={};
  for(const star of stars){
    if(star.index>=count)break;
    projectStar(star.x,star.y,star.z,p);
    if(!withinView(p,1))continue;
    const width=bright?star.width*clamp(p.s*G.zoom,.69,1.35):star.width;
    path.rect(p.x-width*.5,p.y-width*.5,width,width);
  }
}
function drawGalaxyDust(projectStar){
  galaxyDust??=createGalaxyDust();
  const count=G.quality==='high'?880:G.quality==='balanced'?460:180;
  const steady=dustLayer?.project===projectStar&&dustLayer.count===count;
  if(!steady){
    dustLayer={project:projectStar,count,center:projectStar(0,0,0),faint:null,bright:null};
  }else if(!dustLayer.faint){
    // A moving camera discards its paths on the next frame. Only retain them once the view settles.
    dustLayer.faint=new Path2D();dustLayer.bright=new Path2D();
    traceDust(dustLayer.faint,galaxyDust.faint,count,projectStar,false);
    traceDust(dustLayer.bright,galaxyDust.bright,count,projectStar,true);
  }
  glow(dustLayer.center.x,dustLayer.center.y,Math.min(730,290*G.zoom),'#33314d',.46,'haze');
  ctx.fillStyle='#959cbf';ctx.globalAlpha=.17;
  if(steady)ctx.fill(dustLayer.faint);
  else{ctx.beginPath();traceDust(ctx,galaxyDust.faint,count,projectStar,false);ctx.fill();}
  ctx.fillStyle='#bec9e1';ctx.globalAlpha=.29;
  if(steady)ctx.fill(dustLayer.bright);
  else{ctx.beginPath();traceDust(ctx,galaxyDust.bright,count,projectStar,true);ctx.fill();}
  ctx.globalAlpha=1;
}
function projectStars(projectStar,now,burstMoved){
  if(starGeometry?.project!==projectStar||starGeometry.visible!==G.visible||burstMoved){
    starGeometry={visible:G.visible,project:projectStar};
    projectionTick++;
    G.projs.length=0;
    arrivingStars.length=0;
    for(const band of starBands)band.length=0;
    for(const band of faintStarBands)band.length=0;
    for(const n of G.visible){
      const item=n.screen??={n,p:{},arrival:1};
      projectStar(n.x,n.y,n.z,item.p);
      if(!withinView(item.p,40))continue;
      n.screenTick=projectionTick;
      G.projs.push(item);
      if(n.softHalo)starBands[n.breathBand].push(item);
      else faintStarBands[n.colorIndex*BREATH_PERIODS.length+n.breathBand].push(item);
      if(n.bornAt!=null)arrivingStars.push(item);
    }
  }
  let pending=0;
  for(const item of arrivingStars){
    item.arrival=reduced?1:clamp((now-item.n.bornAt)/700,0,1);
    if(item.arrival===1)item.n.bornAt=null;
    else arrivingStars[pending++]=item;
  }
  arrivingStars.length=pending;
}
function edgesForFrame(focusGroup,hoverId,selectedId){
  if(edgePlan?.group===focusGroup&&edgePlan.hover===hoverId&&edgePlan.selected===selectedId&&
    edgePlan.lines===G.lines&&edgePlan.visibility===G.visibleIds)return edgePlan;
  const direct=hoverId?selectedEdges(hoverId):[];
  const neighbors=new Set(direct.map(edge=>edge.a===hoverId?edge.b:edge.a));
  const priority=new Map(direct.map(edge=>[edge,2]));
  for(const edge of selectedId?selectedEdges(selectedId):[]){
    if(!priority.has(edge))priority.set(edge,0);
  }
  for(const id of neighbors){
    for(const edge of edgesByNode.get(id)||[]){
      if(priority.size>=48)break;
      if(!priority.has(edge))priority.set(edge,1);
    }
    if(priority.size>=48)break;
  }
  const highlight=[...priority].map(([edge,level])=>({edge,level}));
  const context=G.lines==='all'?G.edges:edgesByGroup.get(focusGroup)||[];
  return edgePlan={group:focusGroup,hover:hoverId,selected:selectedId,lines:G.lines,visibility:G.visibleIds,highlight,context,priority,neighbors};
}
function drawnStar(n){return n?.screenTick===projectionTick?n.screen:null;}
function growingCurve(from,to,mx,my,progress){
  const cx=from.x+(mx-from.x)*progress,cy=from.y+(my-from.y)*progress;
  const x=cx+(mx+(to.x-mx)*progress-cx)*progress;
  const y=cy+(my+(to.y-my)*progress-cy)*progress;
  ctx.beginPath();ctx.moveTo(from.x,from.y);ctx.quadraticCurveTo(cx,cy,x,y);ctx.stroke();
  return{x,y};
}
function drawEdge(edge,level,hoverId,linkGrow,now,inGroup){
  const a=drawnStar(edge.from)?.p,b=drawnStar(edge.to)?.p;
  if(!a||!b||entry&&(edge.a===entry.id||edge.b===entry.id))return false;
  const direct=level===2,mx=(a.x+b.x)/2+edge.bend,my=(a.y+b.y)/2-edge.bend;
  ctx.globalAlpha=direct?.62:level===1?.26:level===0||inGroup?.20:.05;
  ctx.strokeStyle=direct?'#dff0ff':level===1?'#a9cde8':'#6c94b5';
  ctx.lineWidth=direct?1.05:level===1?.7:.5;
  if(silk?.edges.has(edge)){
    const elapsed=now-silk.started,index=silk.edges.get(edge),progress=clamp((elapsed-index*ENTRY.stagger)/ENTRY.grow,0,1);
    const fade=1-clamp((elapsed-silk.fullAt-ENTRY.hold)/ENTRY.fade,0,1);
    if(fade<1){ctx.globalAlpha*=1-fade;growingCurve(a,b,mx,my,1);}
    if(progress>0){
      const from=edge.a===silk.id?a:b,to=edge.a===silk.id?b:a;
      ctx.save();ctx.globalCompositeOperation='screen';ctx.globalAlpha=.72*fade;ctx.lineWidth=1.2;ctx.strokeStyle='#d9efff';
      const head=growingCurve(from,to,mx,my,progress);
      // Reuse the curve for its soft outer stroke without a per-edge blur pass.
      ctx.globalAlpha=.115*fade;ctx.strokeStyle='#9bcff4';ctx.lineWidth=3.6;ctx.stroke();
      if(progress<1){ctx.globalAlpha=.95*fade;ctx.fillStyle='#f1faff';ctx.beginPath();ctx.arc(head.x,head.y,2,0,Math.PI*2);ctx.fill();}
      ctx.restore();
    }
  }else if(direct&&linkGrow<1){
    const from=edge.a===hoverId?a:b,to=edge.a===hoverId?b:a;
    const head=growingCurve(from,to,mx,my,linkGrow);
    ctx.globalAlpha=.85;ctx.fillStyle='#eaf6ff';ctx.beginPath();ctx.arc(head.x,head.y,1.5,0,Math.PI*2);ctx.fill();
  }else{
    ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.quadraticCurveTo(mx,my,b.x,b.y);ctx.stroke();
    if(direct){ctx.globalAlpha=.12;ctx.lineWidth=4;ctx.strokeStyle='#bfe3ff';ctx.stroke();}
  }
  return true;
}
const breathLight=new Float32Array(BREATH_PERIODS.length);
function drawStarHighlights(focus,neighbors,dt){
  if(focus&&!starHighlights.has(focus))starHighlights.set(focus,0);
  if(neighbors)for(const id of neighbors)if(!starHighlights.has(id))starHighlights.set(id,0);
  const blend=reduced?1:1-Math.exp(-dt*10);
  for(const [id,previous] of starHighlights){
    const item=drawnStar(G.byId.get(id));
    const target=id===focus?1:(neighbors?.has(id)?0.42:0);
    const opacity=previous+(target-previous)*blend;
    if(!item||target===0&&opacity<.012){starHighlights.delete(id);continue;}
    starHighlights.set(id,opacity);
    const {n,p}=item,color=STAR_TINTS[n.colorIndex];
    glow(p.x,p.y,32,color,opacity*.36);
    glow(p.x,p.y,15,color,opacity*.44,'star');
  }
}
function drawMemoryStars(focus,nbrs,dt=0){
  // Keep the softer, broader halos attached to the same stars during orbit
  // and catalog updates. Faint stars render in batches and stay visible.
  for(let band=0;band<BREATH_PERIODS.length;band++){
    breathLight[band]=reduced?.5:.5+.5*Math.sin(G.sceneTime*2*Math.PI/BREATH_PERIODS[band]+band*2.39996);
  }
  ctx.globalCompositeOperation='source-over';
  for(const item of arrivingStars){
    const {n,p,arrival}=item;
    glow(p.x,p.y,30+arrival*12,STAR_TINTS[n.colorIndex],.16*Math.sin(Math.PI*arrival));
  }
  drawStarHighlights(focus,nbrs,dt);
  for(let index=0;index<faintStarBands.length;index++){
    const band=faintStarBands[index];if(!band.length)continue;
    ctx.fillStyle=STAR_TINTS[Math.floor(index/BREATH_PERIODS.length)];
    ctx.globalAlpha=.72+.04*breathLight[index%BREATH_PERIODS.length];
    ctx.beginPath();
    for(const {n,p} of band){
      const width=clamp(n.starDiameter*p.s*G.zoom*.115,1.02,2.12),half=width*.5;
      ctx.rect(p.x-half,p.y-half,width,width);
    }
    ctx.fill();
  }
  for(let band=0;band<starBands.length;band++){
    ctx.globalAlpha=.89+.07*breathLight[band];
    for(const {n,p} of starBands[band]){
      const width=n.starDiameter*clamp(p.s*G.zoom,.63,1.48),half=width*.5;
      const diffraction=n.diffraction&&G.quality!=='low';
      const key=n.colorIndex*STAR_SPECTRA.length+n.spectrum+(diffraction?diffractionOffset:0);
      let texture=memoryTextures[key]??=paintMemoryStar(STAR_CORONAS[n.colorIndex],STAR_SPECTRA[n.spectrum],diffraction);
      // Prefilter tiny cores at twice their screen resolution. Directly reducing
      // a 64px texture to a few pixels changes its brightness as it moves.
      const pixelWidth=width*DPR;
      if(pixelWidth<12){
        const level=clamp(Math.round(pixelWidth/2),3,6);
        const index=key*4+level-3;
        texture=smallMemoryTextures[index]??=filterMemoryStar(texture,level*4);
      }
      ctx.drawImage(texture,p.x-half,p.y-half,width,width);
    }
  }
  ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';
}
function stepBurst(){
  if(!G.bursting) return;
  const dur = 1800;
  const t = reduced ? 1 : (performance.now() - G.burstT0) / dur;
  if (t >= 1) {
    G.bursting = false;
    for(const n of G.nodes){
      if(n.fx===undefined)continue;
      n.x=n.fx;n.y=n.fy;n.z=n.fz;
    }
    return;
  }
  // easeOutCubic：先冲出去，尾巴慢慢停住
  const k = 1 - Math.pow(1 - t, 3);
  // 旋开：开始时多转一点，散开过程中角度收到 0（看起来像螺旋甩出去）
  const spin = (1 - k) * 1.9;
  const ca = Math.cos(spin), sa = Math.sin(spin);
  for (const n of G.nodes) {
    if (n.fx === undefined) continue;
    const ix = n.bx + (n.fx - n.bx) * k;
    const iy = n.by + (n.fy - n.by) * k;
    const iz = n.bz + (n.fz - n.bz) * k;
    n.x = ix * ca - iz * sa;
    n.y = iy;
    n.z = ix * sa + iz * ca;
  }
}
function draw(dt=0){
  const now=performance.now();
  const burstMoved=G.bursting;
  stepBurst();
  stepEntry(now,dt);background();
  if(!ctx)return;
  ctx.globalCompositeOperation='source-over';ctx.clearRect(0,0,W,H);
  stepThreeBody(dt);
  const viewport=sceneViewport(),projectStar=sceneProjection(viewport);
  drawGalaxyDust(projectStar);
  if(visibleCountsKey!==G.visible){
    visibleCountsKey=G.visible;visibleCounts=new Map();
    for(const n of G.visible)visibleCounts.set(n.group,(visibleCounts.get(n.group)||0)+1);
  }
  G.gps.length=0;
  for(const g of G.groups){
    const count=visibleCounts.get(g.index);if(!count)continue;
    const item=g.projection??={g,p:{},count:0};
    item.count=count;
    projectStar(g.cx,g.cy,g.cz,item.p);
    if(withinView(item.p,Math.min(180,g.spread*item.p.s*G.zoom*2)))G.gps.push(item);
  }
  const selectedNode=G.selected?G.byId.get(G.selected):null,hoverNode=G.hover?.type==='node'?G.byId.get(G.hover.id):null;
  const selectedGroup=G.selectedGroup||(selectedNode?G.groups[selectedNode.group]?.key:null);
  const focusGroup=selectedGroup||(G.hover?.type==='group'?G.hover.id:null);
  ctx.globalCompositeOperation='screen';
  for(const {g,p} of G.gps){
    if(selectedGroup!==g.key)continue;
    const size=clamp(g.spread*p.s*G.zoom*3,50,245);
    glow(p.x,p.y,size,g.color,.18);
  }
  ctx.globalCompositeOperation='source-over';
  projectStars(projectStar,now,burstMoved);
  const linkedNode=closingCard?G.byId.get(closingCard.id):!entry&&selectedNode;
  if(linkedNode&&!$('panel').hidden)syncPanelLink(drawnStar(linkedNode)?.p);
  const focus=hoverNode?.id||G.selected;
  const hoverId=hoverNode?.id||null,linkGrow=reduced?1:clamp((now-(G.hoverLinkT0||0))/300,0,1);
  let neighbors=null;
  if(G.lines!=='off'){
    const plan=edgesForFrame(focusGroup,hoverId,G.selected);
    neighbors=plan.neighbors;
    const limit=G.lines==='all'?750:G.selectedGroup?360:G.selected?160:72;
    let count=0;
    for(const edge of plan.context){
      if(!plan.priority.has(edge)&&drawEdge(edge,-1,hoverId,linkGrow,now,focusGroup===edge.group)&&++count>=limit)break;
    }
    for(const {edge,level} of plan.highlight)drawEdge(edge,level,hoverId,linkGrow,now,false);
  }
  // RING_OFF_V1: selected stars stay readable through light, without a ring.
  drawMemoryStars(focus,neighbors,dt);
  const cores=G.coreBodies;
  const corePoints=cores.map(c=>projectStar(c.x,c.y,c.z));
  // 丝线：一圈回路 主人 → 电脑（阿枢）→ 伙伴 → 主人
  // 线不是直的：用二次贝塞尔，控制点随时间来回摆，像被水推着动
  if(G.coreSplitDoneAt && !G.coreSplit){
    const now = reduced?0:G.sceneTime*1000;
    const since = reduced?Infinity:performance.now() - G.coreSplitDoneAt;
    const pts = corePoints;
    const idx = (name) => { const i = cores.findIndex(c => c.name === name); return i < 0 ? 0 : i; };
    const chain = [ [idx('主人'), idx('电脑')], [idx('电脑'), idx("cetvia:profile-companion")], [idx("cetvia:profile-companion"), idx('主人')] ];
    const STEP = 560, FADE = 120, AMP = 9;
    let segIndex = 0;
    for (const [from, to] of chain) {
      const t0 = segIndex * STEP;
      if (since < t0) break;
      const grow = Math.min(1, (since - t0) / (STEP * 0.78));
      const alpha = Math.min(1, Math.max(0, (since - t0) / FADE));
      const a = pts[from], b = pts[to];
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
      // 垂直于连线的方向 + 呼吸摆动（每段相位不同）
      const nx = -dy / len, ny = dx / len;
      const wobble = Math.sin(now / 1700 + segIndex * 2.1) * AMP + Math.sin(now / 950 + segIndex) * AMP * 0.2;
      const cx = (a.x + b.x) / 2 + nx * wobble;
      const cy = (a.y + b.y) / 2 + ny * wobble;
      const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
      grad.addColorStop(0, cores[from].color); grad.addColorStop(1, cores[to].color);
      ctx.save(); ctx.globalCompositeOperation = 'screen'; ctx.lineWidth = .85;
      ctx.strokeStyle = grad; ctx.globalAlpha = .36 * alpha;
      const head = growingCurve(a,b,cx,cy,grow);
      if (grow < 1) { ctx.globalAlpha = .85 * alpha; ctx.fillStyle = cores[to].color;
        ctx.beginPath(); ctx.arc(head.x, head.y, 1.7, 0, Math.PI * 2); ctx.fill(); }
      ctx.restore();
      segIndex++;
    }
  }
  const reserved=cores.map((core,index)=>drawCore(core,index,corePoints[index]));
  G.labelBoxes=[];ctx.font='11px "Microsoft YaHei",sans-serif';ctx.textAlign='center';
  const selectedLabels=labelState(G.gps);
  const labels=G.gps.filter(item=>selectedLabels.has(item.g.key)).sort((a,b)=>Number(selectedLabels.get(b.g.key).pinned)-Number(selectedLabels.get(a.g.key).pinned)||a.p.z-b.p.z);
  const occupied=[...reserved];
  for(const key of G.labelLayout.keys())if(!selectedLabels.has(key))G.labelLayout.delete(key);
  for(const {g,p,count} of labels){
    const opacity=selectedLabels.get(g.key).alpha,pinned=selectedLabels.get(g.key).pinned;
    const title=g.mapTitle||g.label,text=title.length>24?title.slice(0,23)+'…':title;
    const w=g.labelWidth??=Math.min(268,ctx.measureText(text).width+19);
    const h=23,offset=Math.max(29,g.spread*p.s*G.zoom*1.02),active=pinned||g.key===focusGroup;
    const candidates=[{x:p.x-w/2,y:p.y-offset-h/2},{x:p.x-w/2,y:p.y+offset-h/2},{x:p.x+offset,y:p.y-h/2},{x:p.x-offset-w,y:p.y-h/2}];
    const prior=G.labelLayout.get(g.key);if(prior!==undefined)candidates.unshift(candidates.splice(prior,1)[0]);
    const chosen=candidates.find(({x,y})=>x>=viewport.left+5&&x+w<=viewport.right-5&&y>=viewport.top+5&&y+h<=viewport.bottom-5&&!occupied.some(b=>x<b.x+b.w+6&&x+w+6>b.x&&y<b.y+b.h+5&&y+h+5>b.y));
    if(!chosen)continue;const {x,y}=chosen,box={x,y,w,h,g};
    // Keep a fading label on the same side of its star cluster while its text is readable.
    const original=[{x:p.x-w/2,y:p.y-offset-h/2},{x:p.x-w/2,y:p.y+offset-h/2},{x:p.x+offset,y:p.y-h/2},{x:p.x-offset-w,y:p.y-h/2}];
    G.labelLayout.set(g.key,original.findIndex(candidate=>candidate.x===x&&candidate.y===y));occupied.push(box);
    if(opacity>.25)G.labelBoxes.push(box);roundedRect(x,y,w,h,7);ctx.globalAlpha=(active? .9:.68)*opacity;ctx.fillStyle=active?'#292732':'#10141d';ctx.fill();ctx.globalAlpha=(active? .6:.21)*opacity;ctx.strokeStyle=active?g.color:'#8db4d2';ctx.lineWidth=.6;ctx.stroke();ctx.globalAlpha=(active? .95:.78)*opacity;ctx.fillStyle=active?'#fff1da':'#dce0e7';ctx.fillText(text,x+w/2,y+15.5,w-19);
  }
  ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';ctx.textAlign='left';
  const zoom=Math.round(G.zoom*100)+'%';
  if(zoom!==lastZoomText){lastZoomText=zoom;$('zoomLabel').textContent=zoom;}
}
function frame(timestamp){
  raf=0;if(document.hidden||!sceneOnscreen||G.suspended){lastFrame=null;nextDrawAt=0;return;}
  const animated=!reduced;
  // Fractional vsync timestamps can be rounded down by the browser.
  const due=timestamp+.25;
  if(due>=nextDrawAt){
    const autoRate=entry||drag||silk||G.autoRot&&G.quality!=='low'?60:30;
    const interval=1000/(G.frameRate==='auto'?autoRate:Number(G.frameRate));
    const pointer=hoverPointer,hoveredStar=G.hover?.type==='node'?drawnStar(G.byId.get(G.hover.id)):null;
    if(pointer&&(hoverPending||hoveredStar&&distanceSquared(pointer.x,pointer.y,hoveredStar.p)>19**2)){
      hoverPending=false;
      if(hoverAt(pointer.x,pointer.y))G.dirty=true;
    }
    if(animated||G.dirty){
      const elapsed=lastFrame===null?0:clamp((timestamp-lastFrame)/1000,0,.15);
      if(animated){
        G.sceneTime+=elapsed;
        if(labelsAnimate())G.labelTime+=elapsed;
        const desiredRate=G.hover?.type==='node'?.15:1;
        rotationRate+=(desiredRate-rotationRate)*(1-Math.exp(-elapsed*7));
        if(G.autoRot&&!drag)G.rotY+=elapsed*.023*rotationRate;
      }
      lastFrame=timestamp;G.dirty=false;draw(animated?elapsed:0);
    }
    // Skip deadlines missed on slower displays without accumulating catch-up frames.
    const deadline=nextDrawAt||timestamp;
    nextDrawAt=deadline+(Math.floor((due-deadline)/interval)+1)*interval;
  }
  if((animated||G.dirty||hoverPending)&&!raf)raf=requestAnimationFrame(frame);
}

function pauseScene(){
  if(raf)cancelAnimationFrame(raf);
  raf=0;lastFrame=null;nextDrawAt=0;clearHover();
  syncWorkshopMotion();
}
if(typeof IntersectionObserver==='function'){
  new IntersectionObserver(entries=>{
    sceneOnscreen=entries[0]?.isIntersecting??true;
    if(!sceneOnscreen)pauseScene();
    else{syncWorkshopMotion();mark();}
  }).observe(cv);
}

function distanceSquared(x,y,p){return (x-p.x)**2+(y-p.y)**2;}
function indexHits(){
  if(hitProjection===projectionTick)return;
  hitProjection=projectionTick;
  hitPitch=Math.ceil((W+80)/HIT_CELL)+1;hitRows=Math.ceil((H+80)/HIT_CELL)+1;
  const size=hitPitch*hitRows;
  if(hitHeads.length<size)hitHeads=new Int32Array(size);
  if(hitNext.length<G.projs.length)hitNext=new Int32Array(G.projs.length);
  hitHeads.fill(-1,0,size);
  for(let i=G.projs.length-1;i>=0;i--){
    const {p}=G.projs[i];
    const cell=Math.floor((p.x+40)/HIT_CELL)+Math.floor((p.y+40)/HIT_CELL)*hitPitch;
    hitNext[i]=hitHeads[cell];hitHeads[cell]=i;
  }
}
function hitAt(x,y,sticky=false){
  indexHits();
  let best=15**2,nearest=null,nearestIndex=Infinity;
  const minX=Math.max(0,Math.floor((x+25)/HIT_CELL)),maxX=Math.min(hitPitch-1,Math.floor((x+55)/HIT_CELL));
  const minY=Math.max(0,Math.floor((y+25)/HIT_CELL)),maxY=Math.min(hitRows-1,Math.floor((y+55)/HIT_CELL));
  for(let row=minY;row<=maxY;row++)for(let col=minX;col<=maxX;col++){
    for(let i=hitHeads[row*hitPitch+col];i>=0;i=hitNext[i]){
      const item=G.projs[i],d=distanceSquared(x,y,item.p);
      if(d<best||nearest&&d===best&&i<nearestIndex){best=d;nearest=item.n;nearestIndex=i;}
    }
  }
  if(sticky&&G.hover?.type==='node'){
    const previous=drawnStar(G.byId.get(G.hover.id)),radius=nearest?Math.sqrt(best)+4:19;
    if(previous&&distanceSquared(x,y,previous.p)<=radius**2)return G.hover;
  }
  if(nearest)return{type:'node',id:nearest.id};
  for(const {x:left,y:top,w,h,g} of G.labelBoxes){
    if(x>=left&&x<=left+w&&y>=top&&y<=top+h)return{type:'group',id:g.key};
  }
  best=Infinity;let group=null;
  for(const {g,p} of G.gps){
    const d=distanceSquared(x,y,p);
    if(d<best&&d<Math.max(22,g.spread*p.s*G.zoom)**2){best=d;group=g;}
  }
  return group?{type:'group',id:group.key}:null;
}
function clearHover(){
  const changed=!!G.hover;
  hoverPointer=null;hoverPending=false;G.hover=null;
  if(changed){cv.classList.remove('pointing');tip.hidden=true;}
  return changed;
}
function queueHover(x,y){
  hoverPointer={x,y};hoverPending=true;
  if(!raf&&sceneOnscreen&&!document.hidden&&!G.suspended)raf=requestAnimationFrame(frame);
}
function hoverAt(x,y){
  const next=hitAt(x,y,true),changed=next?.id!==G.hover?.id||next?.type!==G.hover?.type;
  if(changed){
    G.hover=next;G.hoverLinkT0=performance.now();
    cv.classList.toggle('pointing',!!next);tip.hidden=!next;
    if(next?.type==='node'){
      const n=G.byId.get(next.id);
      tip.replaceChildren(create('b',n.subject+' · '+NAMES[n.scope]),create('span',n.content.slice(0,95)+(n.content.length>95?'…':'')),create('div','点击阅读全文','mini'));
    }else if(next){
      const g=G.groups.find(group=>group.key===next.id);
      tip.replaceChildren(create('b',g.label),create('span',g.count+' 条记忆 · 点击浏览星座'));
    }
  }
  if(next)tip.style.transform='translate3d('+clamp(x+15,10,Math.max(10,W-288))+'px,'+clamp(y+14,10,Math.max(10,H-145))+'px,0)';
  return changed;
}
let drag=null,moved=false,pinch=null;const pointers=new Map();
cv.addEventListener('pointerdown',event=>{
  if(event.button!==0&&event.button!==2)return;
  cv.setPointerCapture?.(event.pointerId);
  pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
  moved=false;
  if(pointers.size===2){
    cancelEntry();
    const [a,b]=[...pointers.values()];
    pinch={distance:Math.hypot(a.x-b.x,a.y-b.y),zoom:G.zoom};drag=null;moved=true;
  }else{
    // Capture the star under the press, even when the camera moves before release.
    drag={id:event.pointerId,x:event.clientX,y:event.clientY,pan:event.button===2||event.shiftKey,
      hit:event.button===0?hitAt(event.clientX,event.clientY):null,px:G.panX,py:G.panY,ry:G.rotY,rx:G.rotX};
  }
  if(clearHover())mark();cv.classList.add('drag');
});
cv.addEventListener('pointermove',event=>{if(pointers.has(event.pointerId))pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});if(pinch&&pointers.size===2){const [a,b]=[...pointers.values()];G.zoom=clamp(pinch.zoom*Math.hypot(a.x-b.x,a.y-b.y)/Math.max(1,pinch.distance),.25,7);moved=true;mark();return;}if(drag&&drag.id===event.pointerId){const dx=event.clientX-drag.x,dy=event.clientY-drag.y;if(Math.hypot(dx,dy)>5)moved=true;if(!moved)return;cancelEntry();if(drag.pan){G.panX=drag.px+dx;G.panY=drag.py+dy;}else{G.rotY=drag.ry+dx*.005;G.rotX=clamp(drag.rx+dy*.005,-1.3,1.3);setAuto(false);}mark();return;}if(event.pointerType!=='touch'&&!drag)queueHover(event.clientX,event.clientY);});
function endPointer(event,cancel=false){
  pointers.delete(event.pointerId);
  if(!cancel&&event.button===0&&!moved&&!pinch&&drag?.id===event.pointerId){
    const hit=drag.hit;
    if(hit?.type==='node'&&G.visibleIds.has(hit.id))selectNode(hit.id);
    else if(hit?.type==='group')void selectGroup(hit.id);
  }
  drag=null;pinch=null;if(pointers.size)moved=true;cv.classList.remove('drag');mark();
}
cv.addEventListener('pointerup',event=>endPointer(event));cv.addEventListener('pointercancel',event=>endPointer(event,true));cv.addEventListener('lostpointercapture',()=>{if(!pointers.size){drag=null;pinch=null;cv.classList.remove('drag');}});
cv.addEventListener('pointerleave',()=>{if(!drag&&clearHover())mark();});cv.addEventListener('contextmenu',event=>event.preventDefault());
cv.addEventListener('wheel',event=>{event.preventDefault();cancelEntry();clearHover();const center=viewCenter(),before=G.zoom,next=clamp(before*Math.exp(-event.deltaY*.0011),.25,7),ratio=next/before;G.panX=event.clientX-center.x-(event.clientX-center.x-G.panX)*ratio;G.panY=event.clientY-center.y-(event.clientY-center.y-G.panY)*ratio;G.zoom=next;mark();},{passive:false});
cv.addEventListener('dblclick',fit);
document.querySelectorAll('[data-scope]').forEach(button=>button.onclick=()=>{G.scope=button.dataset.scope;updateFilters();fit();});
$('search').addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>void search(),180);});
$('search').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();clearTimeout(searchTimer);void search(true);}});
$('clearSearch').onclick=()=>{clearTimeout(searchTimer);$('search').value='';void search();$('search').focus();};
$('clearFilters').onclick=()=>{clearTimeout(searchTimer);G.scope='all';category='';$('category').value='';$('search').value='';void search();fit();};
$('category').onchange=()=>{category=$('category').value;updateFilters();};
$('listButton').onclick=()=>{G.showList=!G.showList;updateFilters();fit();};$('btnRot').onclick=()=>setAuto(!G.autoRot);$('btnReset').onclick=()=>{fit();};$('btnLines').onclick=()=>{G.lines=G.lines==='focus'?'all':G.lines==='all'?'off':'focus';$('btnLines').textContent='辅助线：'+({focus:'聚焦',all:'全部',off:'关闭'})[G.lines];saveViewSettings();mark();};$('panelX').onclick=closePanel;
$('quality').onchange=()=>{G.quality=$('quality').value;sprites.clear();saveViewSettings();resize();};
$('frameRate').onchange=()=>{applyFrameRate($('frameRate').value);saveViewSettings();};
$('btnLabels').onclick=()=>setLabelMode(G.labelMode==='ambient'?'all':G.labelMode==='all'?'focus':'ambient');
function help(show){$('help').hidden=!show;$('helpMask').hidden=!show;if(show)$('helpClose').focus();else $('helpButton').focus();}
$('helpButton').onclick=()=>help(true);$('helpClose').onclick=()=>help(false);$('helpMask').onclick=()=>help(false);
addEventListener('keydown',event=>{
  const tag=event.target.tagName;
  if(event.key==='Escape'){event.preventDefault();if(!G.selected&&!G.selectedGroup&&!$('help').hidden){help(false);return;}if(G.selected||G.selectedGroup){closePanel();return;}if(tag==='INPUT')event.target.blur();return;}
  if(['INPUT','TEXTAREA','SELECT'].includes(tag)||event.target.isContentEditable)return;
  if(event.code==='Space'){event.preventDefault();setAuto(!G.autoRot);}
  else if(event.key==='/'){event.preventDefault();$('search').focus();}
  else if(event.key==='Home'){event.preventDefault();fit();}
  else if(G.selected&&['ArrowLeft','ArrowRight'].includes(event.key)){event.preventDefault();stepMemory(event.key==='ArrowLeft'?-1:1);}
});
function hideLoader(note){
  const el=document.getElementById('loader'); if(!el||el.classList.contains('done')) return;
  if(note){const s=document.getElementById('loaderSub'); if(s) s.textContent=note;}
  el.classList.add('done');
}
setTimeout(()=>hideLoader('还在算位置，先看能得到的那部分'), 9000);
async function readCatalog(signal,{revision='',query='',report=false}={}){
  const rows=new Map();
  let offset=0,first;
  while(true){
    const params=new URLSearchParams({catalog:'1',offset:String(offset),limit:'500'});
    if(revision&&offset===0&&!query)params.set('revision',revision);
    if(query)params.set('q',query);
    const data=await request(api('/api/starmap/view?'+params),signal);
    if(!first)first=data;
    if(!first.page||first.unchanged===true)return first;
    if(!data.page||typeof data.page.revision!=='string'||data.page.revision!==first.page.revision)throw Error('记忆刚刚更新，下一次同步会重试。');
    if(!Array.isArray(data.memories))throw Error('记忆目录格式不正确。');
    for(const row of data.memories)if(row?.id!==undefined)rows.set(String(row.id),row);
    if(report&&!G.loaded)$('loaderSub').textContent='正在点亮 '+rows.size+' / '+first.page.total+' 颗星辰';
    const next=data.page.nextOffset;
    if(next===null)break;
    if(!Number.isSafeInteger(next)||next<=offset||!data.memories.length)throw Error('记忆目录分页未完成。');
    offset=next;
  }
  if(rows.size!==first.page.total)throw Error('记忆目录有变动，下一次同步会重试。');
  return {...first,memories:[...rows.values()]};
}
async function search(openFirst=false){
  const next=$('search').value.trim();
  const same=G.query===next;
  G.query=next;if(!same)searchIds=null;
  searchRequest?.abort();searchRequest=null;
  const version=++searchVersion;
  updateFilters(!same);
  if(next&&catalog&&!window.__STARMAP_PREVIEW){
    const controller=new AbortController();searchRequest=controller;
    const timeout=setTimeout(()=>controller.abort(),15000);
    $('resultLabel').textContent='正在搜索全文…';
    try{
      const data=await readCatalog(controller.signal,{query:next});
      if(version!==searchVersion)return;
      searchIds=new Set(data.memories.map(row=>String(row.id)));
      updateFilters(false);
    }catch{
      if(version!==searchVersion)return;
      $('resultLabel').textContent='预览匹配 · '+G.visible.length+' 条 · 全文搜索暂不可用';
    }finally{clearTimeout(timeout);if(searchRequest===controller)searchRequest=null;}
  }
  if(openFirst&&version===searchVersion&&G.visible[0])selectNode(G.visible[0].id);
}
let pendingFocus='';
function focusRequestedStar(){
  const id=pendingFocus;
  if(!id||!G.byId.has(id))return false;
  pendingFocus='';
  if(!G.visibleIds.has(id)){
    clearTimeout(searchTimer);searchRequest?.abort();searchVersion++;searchIds=null;
    G.scope='all';category='';G.query='';$('category').value='';$('search').value='';updateFilters();
  }
  selectNode(id);return true;
}
async function load(force=false){
  if(document.hidden||G.suspended||(!force&&!sceneOnscreen))return;
  if(loadRequest&&!loadRequest.signal.aborted){
    if(!force)return;
    loadRequest.abort();
  }
  const version=++loadVersion;loadRequest=new AbortController();
  const controller=loadRequest,timeout=setTimeout(()=>controller.abort(),30000);
  $('refresh').disabled=true;$('refresh').textContent='读取中…';
  try{
    let data;
    if(window.__STARMAP_PREVIEW){data=window.__STARMAP_PREVIEW;$('previewLabel').hidden=false;}
    else data=await readCatalog(controller.signal,{revision:catalogRevision,report:true});
    if(version!==loadVersion)return;
    catalog=!!data.page;
    if(!data.unchanged){
      const first=!G.loaded,previousTotal=G.total,selected=G.byId.get(G.selected),changed=build(data);
      G.loaded=true;
      if(first||changed||G.total!==previousTotal)updateFilters(false);
      if(first)fit();
      else if(changed&&G.selected&&!entry&&selected){
        const active=G.byId.get(selected.id);
        if(active&&(active.hasMoreContent||active.content!==selected.content||active.title!==selected.title||
           active.ts!==selected.ts||active.importance!==selected.importance||active.hits!==selected.hits)){
          const panel=$('panelContent'),scroll=panel.scrollTop;
          const body=panel.querySelector('.body')?.textContent;
          fillNodePanel(active);
          if(active.hasMoreContent&&active.content===selected.content&&body)panel.querySelector('.body').textContent=body;
          panel.scrollTop=scroll;
        }
      }
      if(changed&&G.query)void search();
    }
    catalogRevision=data.page?.revision||'';
    banner(!catalog&&G.total>G.raw?'旧版桥接只提供部分记忆，请切换至 Cetvia 的新星图入口。':'');
    if(pendingFocus&&!focusRequestedStar()){pendingFocus='';banner('当前记忆星图中找不到这颗星辰。');}
    $('updated').textContent=new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})+' 已同步';
  }
  catch(error){if(version!==loadVersion||G.suspended)return;const text=error.name==='AbortError'?'读取超时，请检查桥接连接。':String(error.message||error);if(G.loaded)banner('更新失败，保留上次星图。'+text);else message('星图暂时没有连上',text,true);}
  finally{clearTimeout(timeout);if(version===loadVersion){loadRequest=null;hideLoader();$('refresh').disabled=false;$('refresh').textContent='刷新';}}
}
$('refresh').onclick=()=>void load();$('retry').onclick=()=>void load();$('bannerRetry').onclick=()=>void load();
addEventListener('message',event=>{
  memoryActions.configure(event);
  if(event.source!==window.parent||window.parent===window||event.data?.type!=='cetvia:starmap')return;
  const action=event.data.action;
  if(action==='recent-stars'){
    const enabled=event.data.enabled===true;
    if(!enabled&&!G.recentStars)return;
    G.recentStars=enabled;G.showList=enabled;
    if(enabled){
      clearTimeout(searchTimer);searchRequest?.abort();searchVersion++;searchIds=null;
      G.scope='all';category='';G.query='';$('category').value='';$('search').value='';closePanel();
    }
    updateFilters();
    return;
  }
  if(action==='focus'){
    const id=event.data.id;
    const keyPattern=SOURCE?/^[1-9]\d{0,15}$/:/^(soul|user|project|fact|lesson|topic|rules):[A-Za-z0-9_-]{1,64}$/;
    if(!['file://','null','http://127.0.0.1:5173','http://localhost:5173'].includes(event.origin)||
       typeof id!=='string'||!keyPattern.test(id))return;
    pendingFocus=id;
    if(!focusRequestedStar())void load(true);
    return;
  }
  if(action==='glass'){
    const {tint,opacity,blur,transparent}=event.data;
    if(typeof tint!=='string'||!/^#[0-9a-f]{6}$/i.test(tint)||!Number.isFinite(opacity)||opacity<0||opacity>1||
       !Number.isFinite(blur)||blur<0||blur>32)return;
    const root=document.documentElement;
    root.style.setProperty('--glass-color',tint);
    root.style.setProperty('--glass-dark','color-mix(in srgb,'+tint+' 64%,#02050c)');
    root.style.setProperty('--glass-opacity',opacity*100+'%');
    root.style.setProperty('--glass-blur',blur+'px');
    root.dataset.glass=transparent===true?'transparent':'glass';
    return;
  }
  if(action==='pause'){G.suspended=true;pauseScene();loadRequest?.abort();searchRequest?.abort();return;}
  if(action==='resume'||action==='refresh'||action==='memory-updated'){
    if(action==='resume'){G.suspended=false;syncWorkshopMotion();mark();}
    void load(action==='memory-updated');
  }
});
motionPreference?.addEventListener('change',event=>{reduced=event.matches;lastFrame=null;nextDrawAt=0;syncWorkshopMotion();if(reduced){setAuto(false);if(entry)stepEntry(performance.now());silk=null;}mark();});
addEventListener('resize',resize);document.addEventListener('visibilitychange',()=>{if(document.hidden)pauseScene();else{syncWorkshopMotion();mark();void load();}});addEventListener('pagehide',()=>{cancelEntry();if(raf)cancelAnimationFrame(raf);if(loadRequest)loadRequest.abort();if(entityRequest)entityRequest.abort();});
if(!ctx)message('当前环境不支持星图画面','仍可使用搜索和记忆列表浏览。');
restoreViewSettings();resize();setAuto(!reduced);void load();setInterval(()=>void load(),SYNC_MS);
</script></body></html>`;
}
