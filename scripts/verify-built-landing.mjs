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
    const prompt=page.locator(".engine-prompt");
    const guide=await context.request.get(origin+await prompt.locator("a").getAttribute("href"));
    assert.match(await guide.text(),/^# Mycellios Engine API setup/);
    await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{window.engineText=text;}}}));
    await prompt.getByRole("button",{name:"Copy Engine prompt"}).click();
    assert.equal(await page.evaluate(()=>window.engineText),await prompt.locator("code").textContent());
    await prompt.getByText("Copied",{exact:true}).waitFor();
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
    const print=page.locator('#mycelium');
    assert.equal(await page.locator(".home-hero #mycelium").count(),0);
    assert(await print.evaluate(el=>{
      const box=el.getBoundingClientRect(), parent=el.parentElement.getBoundingClientRect();
      return box.width<=760 && Math.abs(box.left+box.right-parent.left-parent.right)<2;
    }),"Network print size or alignment");
    assert(await print.evaluate(el=>!!(document.querySelector("#engine").compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)));
    await print.evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
    const artwork=print.locator(".home-artwork img");
    await artwork.evaluate(image=>image.decode());
    assert.equal(await artwork.getAttribute("src"),"/assets/landing/network-fruiting.webp");
    assert.equal(await print.getByRole("slider").count(),0);
    assert(await print.evaluate(el=>el.scrollWidth<=el.clientWidth+2),'Network print overflow');
    const engine=page.locator('#engine');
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
    await page.goto(`${origin}/earn#reward-flow`);
    const earn = page.locator('[data-qa="earn"]');
    await earn.getByRole("heading",{name:"Earn AI Credits",level:1}).waitFor();
    const earnMint = earn.locator(".earn-mint");
    assert.equal(await earnMint.getAttribute("data-state"),"static");
    assert.equal(await earnMint.getByRole("button").count(),0);
    assert.equal(await earnMint.getByRole("listitem").count(),3);
    assert.equal(await earn.getByRole("link",{name:"Start in browser"}).getAttribute("href"),"https://www.mycellios.com/agent");
    assert.equal(await earn.getByRole("link",{name:"Download app",exact:true}).getAttribute("href"),"/downloads/desktop");
    assert.equal(await earn.locator('a[href="/spore/rewards"]').count(),0);
    await earn.getByText(/can’t be exchanged for cash or \$SPORE/).waitFor();
    assert(await earn.locator("#reward-flow").evaluate(el=>el.getBoundingClientRect().top<innerHeight),"Reward link missed its section");
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"Earn overflow");
    await page.evaluate(()=>window.scrollTo({top:0,behavior:"instant"}));
    if(viewport.width===390) assert(await earnMint.locator(".earn-art").evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight),"Earn art below mobile fold");
    await earnMint.scrollIntoViewIfNeeded();
    await page.emulateMedia({reducedMotion:"no-preference"});
    await earn.locator('.earn-mint[data-state="running"]').waitFor();
    await earnMint.getByRole("button",{name:"Pause example"}).click();
    await earn.locator('.earn-mint[data-state="paused"]').waitFor();
    const avatar = earnMint.locator(".mico-avatar");
    const frozen = await avatar.evaluate(el=>el.style.transform);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.equal(await avatar.evaluate(el=>el.style.transform),frozen,"Paused Mico moved");
    await earnMint.getByRole("button",{name:"Resume example"}).click();
    await earn.locator('.earn-mint[data-state="running"]').waitFor();
    await page.waitForFunction(previous=>document.querySelector(".earn-mint .mico-avatar").style.transform!==previous,frozen);
    await page.emulateMedia({reducedMotion:"reduce"});
    await earn.locator('.earn-mint[data-state="static"]').waitFor();
    assert.equal(await earnMint.getByRole("button").count(),0);
    await page.goto(`${origin}/#build-api`, {waitUntil:'networkidle'});
    const api=page.locator('#build-api');
    await api.locator('pre').waitFor();
    await cover(api);
    assert(await api.evaluate(el=>Math.abs(el.getBoundingClientRect().top)<120),'Direct link missed the API section');
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copiedExample=text;}}}));
    for(const language of ['Python','JavaScript','curl']){
      await api.getByRole('button',{name:language,exact:true}).click();
      const code=await api.locator('pre').textContent();
      assert(code.includes('MYCELLIOS_API_KEY'));
      await api.getByRole('button',{name:'Copy API example'}).click();
      assert.equal(await page.evaluate(()=>window.copiedExample),code,'Syntax highlighting changed the copied example');
    }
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
    // Reprice a fixed email sample, retain the selected model and clear stale prices.
    const chat = (id, output) => ({
      id, name: id, source: 'network', kind: 'chat', launch: 'chat',
      price: { input: '0.000001', output, maximum: true },
    });
    let data = [chat('Bravo', '0.000004')];
    await page.route(origin + '/public/v1/models', route =>
      data ? route.fulfill({ json: { data } }) : route.fulfill({ status: 503 }));
    await page.goto(origin + '/pricing/');
    const refresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const total = page.locator('.pricing-total strong');
    await page.locator('.pricing-total').getByText('$0.1089', { exact: true }).waitFor();
    data = [chat('Alpha', '0.000004'), chat('Bravo', '0.000005')];
    await refresh();
    await page.locator('.pricing-total').getByText('$0.1278', { exact: true }).waitFor();
    assert.equal(await page.locator('#pricing-model').inputValue(), 'Bravo');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Pricing overflow');
    const topUp = page.getByRole('button', { name: '$20', exact: true });
    await topUp.click();
    assert.equal(await page.locator('.pricing-conversion strong').textContent(), '20 Credits');
    assert.equal(await topUp.getAttribute('aria-pressed'), 'true');
    assert.equal(await total.textContent(), '$0.1278', 'Previewing a top-up must not change the model estimate');
    data = null;
    await refresh();
    await page.getByRole('button', { name: 'Try again' }).waitFor();
    assert.equal(await topUp.getAttribute('aria-pressed'), 'true', 'Top-up preview must survive a catalog outage');
    assert.equal(await total.count(), 0);
    assert.deepEqual(errors,[],'Marketing pages raised a browser error');
    await context.close();
  }
  console.log(JSON.stringify({passed:true,compiledChunks:true,desktopAndMobile:true,platformPicker:true,changelogArchive:true,rewards:true,apiExamples:true,guides:true,comparisons:true,integrations:true,illustrations:true,externalRequestsBlocked:true,modelsCalled:0}));
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
