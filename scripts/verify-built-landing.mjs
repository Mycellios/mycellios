/** Qualify real split chunks; never connect a model, account or payment provider. */
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,stat} from 'node:fs/promises';
import path from 'node:path';
import {chromium} from '@playwright/test';
import {ContentSecurityPolicyHeader} from '../src/coordinator/content-security-policy.ts';

const root=path.resolve('landing-dist');
const csp=new ContentSecurityPolicyHeader();csp.addRoot(root);// the coordinator's production policy
const version='0.0.1',sha256='a'.repeat(64);
const file=(id,format,extension)=>({id,format,version,fileName:`Mycellios-${id}.${extension}`,path:`/downloads/desktop/releases/${version}/Mycellios-${id}.${extension}`,bytes:100,sha256});
const catalog={schema:'mycellios-desktop-downloads/1',version,runtimeVersion:version,channel:'preview',automaticUpdates:false,
  packages:[file('windows-x64','EXE','exe'),file('linux-x64','DEB','deb'),file('macos-arm64','DMG','dmg'),file('macos-x64','DMG','dmg')],
  source:{path:`/downloads/desktop/releases/${version}/source.tar.gz`,sha256},
  fedora:{...file('fedora-x64','RPM','rpm'),source:{path:`/downloads/desktop/releases/${version}/source.tar.gz`,sha256}}};
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.woff2':'font/woff2'};
const server=createServer(async(req,res)=>{
  try{
    assert.equal(req.method,'GET');const url=new URL(req.url,'http://localhost');
    if(url.pathname==='/public/v1/desktop-downloads'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(catalog));return;}
    const target=path.resolve(root,'.'+decodeURIComponent(url.pathname));
    assert(target===root||target.startsWith(root+path.sep));
    const file=(await stat(target)).isDirectory()?path.join(target,'index.html'):target;
    res.setHeader('Content-Type',types[path.extname(file)]??'application/octet-stream');res.setHeader('Cache-Control','no-store');res.setHeader('Content-Security-Policy',csp.header());res.end(await readFile(file));
  }catch{res.statusCode=404;res.end('Fixture resource unavailable');}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
// Require a real, decodable print in the built output. Directory entries keep their
// original cover across a search, a change of language or a link to a detail page.
async function cover(container) {
  return container.locator('.world-cover img').first().evaluate(async img=>{
    img.loading='eager';
    await img.decode();
    return img.currentSrc;
  });
}

let browser;
try{
  browser=await chromium.launch({headless:true});
  for(const viewport of [{width:1440,height:1000},{width:390,height:844}]){
    const context=await browser.newContext({viewport,reducedMotion:'reduce'});
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{if(/Content Security Policy/i.test(m.text()))errors.push(m.text());});
    const response=await page.goto(origin,{waitUntil:'networkidle'});
    assert.equal(response?.status(),200,'Compiled landing returned an HTTP error');
    try{
      await page.getByRole('heading',{name:'AI agents that plan, research, write and grow with you.',exact:true}).waitFor();
    }catch(error){
      console.error('Compiled landing startup failed:',{
        viewport,
        headings:await page.getByRole('heading').allTextContents(),
        errors,
      });
      throw error;
    }
    await page.locator('#mycellios-loader').waitFor({state:'detached'});
    assert.equal(await page.locator('.home-mesh-node').count(),17);
    assert.equal(await page.locator('#home-title .mico-avatar').count(),1);
    const prompt=page.locator(".setup-prompt");
    assert.equal(await page.locator('.setup-prompt').count(),1);
    await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{window.setupText=text;}}}));
    for(const [product,path] of [['Agent','/mico.md'],['Engine','/engine.md']]){
      const picker=page.getByRole('group',{name:'Choose your product'});
      await picker.getByRole('button',{name:new RegExp(product)}).click();
      await prompt.getByRole('button',{name:'Copy '+product+' prompt'}).click();
      const text='Set up Mycellios '+product+' for me:\nhttps://www.mycellios.com'+path;
      assert.equal(await page.evaluate(()=>window.setupText),text);
      await prompt.getByText('Copied. Paste into your AI assistant.').waitFor();
      assert.equal(await prompt.locator('a').getAttribute('href'),path);
      const guide=await context.request.get(origin+path);
      assert((await guide.text()).startsWith('# Mycellios '+product));
      assert(await prompt.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Setup prompt overflow');
    }
    assert.equal(await page.locator('.engine-spore').count(),1);
    assert.equal(await page.locator('.engine-spore button').isVisible(),false);
    const spore=page.locator('.engine-spore canvas');
    await page.waitForFunction(()=>document.querySelector('.engine-spore canvas')?.width===document.querySelector('.engine-spore canvas')?.height);
    const render=()=>spore.evaluate(canvas=>canvas.toDataURL());
    const reducedFrame=await render();
    await page.waitForTimeout(120);
    assert(reducedFrame===await render(),'Reduced motion must keep the spore still');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await spore.scrollIntoViewIfNeeded();
    await page.waitForFunction(frame=>document.querySelector('.engine-spore canvas').toDataURL()!==frame,reducedFrame);
    await page.getByRole('button',{name:'Pause network animation'}).click();
    const pausedFrame=await render();
    await page.waitForTimeout(120);
    assert(pausedFrame===await render(),'Pausing must freeze the Engine hero');
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await page.locator('#examples').count(),0);
    assert.equal(await page.locator('#engine').count(),1);
    await page.getByRole('group',{name:'Choose your product'}).getByRole('button',{name:/Agent/}).click();
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true}));
    await prompt.getByRole('button',{name:'Copy Agent prompt'}).click();
    assert((await prompt.locator('code').textContent()).endsWith('/mico.md'));
    await page.evaluate(()=>delete navigator.clipboard);
    const tasks=page.getByRole('group',{name:'Choose an example task'});
    const mission=page.locator('#agent .mission');
    await mission.waitFor();
    await mission.locator(".mission-output img").evaluate(image=>{image.loading="eager";return image.decode()});
    assert.equal(await mission.locator(".agent-demo-user").count(),2);
    assert.equal(await mission.locator(".agent-demo-composer").count(),1);
    await page.locator('#examples').evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
    await page.locator('.mission-forest').evaluate(image=>image.decode());
    await mission.getByRole('button',{name:'Open launch brief'}).click();
    await mission.getByRole('heading',{name:'Search beta · Launch brief'}).waitFor();
    await mission.getByRole('button',{name:'Back to team'}).click();
    assert.equal(await mission.locator('.mission-member[data-ready="true"]').count(),3);
    assert(await mission.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Mission overflow');
    for(const [task,request] of [['Research an idea','Help me research'],['Write a brief','Help me turn'],['Create a Mico','Create a Mico'],['Review a project','Review these']]){
      const button=tasks.getByRole('button',{name:task});
      await button.click();
      assert.equal(await button.getAttribute('aria-pressed'),'true');
      assert((await page.locator('#agent .agent-demo-user').textContent()).startsWith(request));
    }
    const team=page.locator('#features .home-team');
    assert.deepEqual(await team.getByRole('heading',{level:3}).allTextContents(),['Research','Planning','Review']);
    await team.locator('img').evaluate(async image=>{image.loading='eager';await image.decode();});
    assert(await team.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Project example overflow');
    await page.getByRole('button',{name:'Choose a download platform',exact:true}).first().click();
    const menu=page.locator('#agent-download-platforms');await menu.waitFor();
    for(const [name,id] of [['macOS · Apple silicon','macos-arm64'],['macOS · Intel','macos-x64'],['Windows','windows-x64'],['Linux · DEB','linux-x64'],['Linux · RPM','fedora-x64']]){
      const link=menu.getByRole('menuitem',{name:new RegExp('^'+name)});
      assert.equal(await link.count(),1,name);await link.locator('svg').first().waitFor();assert.equal(await link.locator('svg').count(),1,name);
      assert.equal(await link.getAttribute('href'),`/downloads/desktop/latest/${id}`,'An already open page must resolve the newest verified installer');
      assert.equal(await link.getAttribute('download'),null,'Do not pin an old filename across a release');
    }
    await page.keyboard.press('Escape');await menu.waitFor({state:'detached'});
    await page.waitForLoadState('networkidle');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'Horizontal overflow');
    assert.equal(await page.locator('#engine').count(),0,'Agent must not repeat the Engine walkthrough');
    assert.equal(await page.locator('#mycelium').count(),0,'Server artwork belongs to Engine');
    await page.goto(origin+'/#mycelium');
    await page.locator('#mycellios-loader').waitFor({state:'detached'});
    const print=page.locator('.home.is-engine #mycelium');
    assert.equal(await page.locator(".home-hero #mycelium").count(),0);
    assert(await print.evaluate(el=>{
      const box=el.getBoundingClientRect(), parent=el.parentElement.getBoundingClientRect();
      return box.width<=760 && Math.abs(box.left+box.right-parent.left-parent.right)<2;
    }),"Network print size or alignment");
    await print.evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
    const artwork=print.locator(".home-artwork img");
    await artwork.evaluate(image=>image.decode());
    assert.equal(await artwork.getAttribute("src"),"/assets/landing/network-fruiting.webp");
    assert.equal(await print.getByRole("slider").count(),0);
    assert(await print.evaluate(el=>el.scrollWidth<=el.clientWidth+2),'Network print overflow');
    await page.goto(origin+'/#engine');
    const engine=page.locator('.home.is-engine #engine');
    await engine.evaluate(el=>el.scrollIntoView({block:"start",behavior:"instant"}));
    await engine.locator('img').evaluate(image=>image.decode());
    assert(await engine.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Engine walkthrough overflow');
    await engine.getByRole('button',{name:'Show routing layer'}).click();
    assert.equal(await engine.locator('#engine-explanation h3').textContent(),'Engine finds a route');
    await engine.getByRole('button',{name:/Inference/}).click();
    assert.equal(await engine.getByRole('button',{name:'Show inference layer'}).getAttribute('aria-pressed'),'true');
    assert.equal(await engine.locator('.engine-play').count(),0);
    await page.emulateMedia({reducedMotion:'no-preference'});
    await engine.getByRole('button',{name:'Play Engine walkthrough'}).click();
    const packet=engine.locator('canvas.engine-paths');
    await engine.locator('canvas[data-leg="reply"]').waitFor();
    await engine.getByRole('button',{name:'Pause Engine walkthrough'}).click();
    assert(await packet.evaluate(el=>el.width>=640 && el.height>=640 && el.getContext("2d").getImageData(0,0,1,1).data[3]===255),"Engine animation must draw a visible frame");
    const still=await packet.evaluate(el=>el.toDataURL());
    await page.waitForTimeout(150);
    assert(still===await packet.evaluate(el=>el.toDataURL()),'The paused packet must stay in place');
    await engine.getByRole("button",{name:"Play Engine walkthrough"}).click();
    await page.waitForFunction(previous=>document.querySelector("#engine canvas").toDataURL()!==previous,still);
    await engine.getByRole('button',{name:'Show request layer'}).click();
    assert.equal(await packet.getAttribute('data-leg'),'request');
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.deepEqual(errors,[],'Compiled landing raised a browser error');
    const changelog=await page.goto(`${origin}/changelog/#desktop-0-4-0`);
    assert.equal(changelog?.status(),200,'Compiled changelog returned an HTTP error');
    await page.locator('#desktop-0-4-0').waitFor();
    assert(await page.locator('[data-release]').count()>10,'The complete archive must load beyond recent releases');
    assert.equal(await page.locator('.changelog-art [data-layer]').count(),3);
    assert.equal(await page.locator('.changelog-motion').isVisible(),false,'Reduced motion should show a static forest');
    await page.locator('.changelog-art img').evaluateAll(images=>Promise.all(images.map(image=>image.decode())));
    const search=page.getByRole('searchbox',{name:'Search updates'});
    await search.fill('no-matching-release-for-this-browser-check');
    await page.getByRole('button',{name:'Clear search'}).click();
    await page.locator('#desktop-0-4-0').waitFor();
    assert.equal(await search.inputValue(),'','Clearing an empty result must restore the archive');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'Changelog horizontal overflow');
    assert.deepEqual(errors,[],'Compiled changelog raised a browser error');
    await page.goto(`${origin}/spore/rewards`);
    const rewards = page.locator(".rewards-page");
    await rewards.getByRole("heading",{name:"AI Credits"}).waitFor();
    await cover(rewards);
    assert.equal(await rewards.locator(".reward-card").count(),2);
    assert.equal(await rewards.getByRole("link",{name:"See how to contribute"}).getAttribute("href"),"/earn");
    await rewards.getByText("Can I exchange Credits for cash or Spore?").click();
    await rewards.getByText(/no claim to future tokens/).waitFor();
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"Rewards overflow");
    await page.goto(`${origin}/#build-api`, {waitUntil:'networkidle'});
    const engineCopy=prompt.getByRole('button',{name:'Copy Engine prompt'});
    await engineCopy.waitFor();
    assert(await engineCopy.evaluate(el=>Math.abs(el.getBoundingClientRect().top)<120),'Direct link missed the Engine prompt');
    await page.goto(`${origin}/guides/`);
    const guideCover=await cover(page.locator('.guide-shelf'));
    await page.locator('.guide-language').click();
    await page.locator('.guide-shelf a').first().click();
    await page.locator('#step-1').waitFor();
    assert.equal(await page.locator('.marketing-shell').getAttribute('lang'),'es');
    assert.equal(await cover(page.locator('.field-hero')),guideCover);
    await page.goto(`${origin}/compare/`);
    await page.getByRole('searchbox',{name:'Search comparisons'}).fill('no-matching-agent');
    await page.getByRole('button',{name:'Clear filters'}).click();
    const comparisonCover=await cover(page.locator('.world-card').filter({hasText:'OpenClaw'}));
    await page.getByRole('searchbox',{name:'Search comparisons'}).fill('OpenClaw');
    assert.equal(await page.locator('.compare-index .world-card').count(),1);
    assert.equal(await cover(page.locator('.compare-index')),comparisonCover);
    await page.locator('.compare-index .world-card').click({position:{x:70,y:32}});
    await page.getByRole('table').waitFor();
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Comparison overflow');
    assert.equal(await cover(page.locator('.field-hero')),comparisonCover);
    await page.goto(`${origin}/integrations/`);
    await page.getByRole('searchbox',{name:'Search integrations'}).fill('Buffer');
    const integrationCover=await cover(page.locator('.integration-directory'));
    await page.locator('.integration-directory a').click();
    await page.getByTestId('integration-endpoint').waitFor();
    assert.equal(await cover(page.locator('.field-hero')),integrationCover);
    assert.deepEqual(errors,[],'Marketing pages raised a browser error');
    await context.close();
  }
  console.log(JSON.stringify({passed:true,compiledChunks:true,desktopAndMobile:true,platformPicker:true,changelogArchive:true,rewards:true,setupPrompts:true,guides:true,comparisons:true,integrations:true,illustrations:true,externalRequestsBlocked:true,modelsCalled:0}));
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
