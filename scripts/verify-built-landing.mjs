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
const types={'.mp4':'video/mp4','.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.woff2':'font/woff2'};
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
    if (viewport.width === 1440) {
      const firstVisit = await context.newPage();
      await firstVisit.emulateMedia({ reducedMotion: 'no-preference' });
      await firstVisit.goto(origin);
      await firstVisit.locator('#examples video#agent').waitFor();
      await firstVisit.evaluate(() => {
        const start = document.startViewTransition.bind(document);
        document.startViewTransition = update => start(async () => {
          await update();
          window.engineSnapshot = Boolean(document.querySelector('.home.is-engine h1'));
        });
      });
      await firstVisit.locator('.product-engine').click();
      await firstVisit.waitForFunction(() => window.engineSnapshot !== undefined);
      assert(await firstVisit.evaluate(() => window.engineSnapshot), 'First transition captured the loading placeholder');
      await firstVisit.waitForFunction(() => !document.documentElement.dataset.homeTravel);
      assert(await firstVisit.locator('.product-agent').evaluate(el => document.activeElement === el),
        'The return action must receive keyboard focus');
      await firstVisit.goBack();
      await firstVisit.locator('.product-engine').waitFor();
      await firstVisit.goForward();
      await firstVisit.locator('.product-agent').waitFor();
      await firstVisit.close();
    }
    const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{if(/Content Security Policy/i.test(m.text()))errors.push(m.text());});
    const response=await page.goto(origin,{waitUntil:'networkidle'});
    assert.equal(response?.status(),200,'Compiled landing returned an HTTP error');
    try{
      await page.getByRole('heading',{name:/Mycellios\s*Agent/i,level:1}).waitFor();
    }catch(error){
      console.error('Compiled landing startup failed:',{
        viewport,
        headings:await page.getByRole('heading').allTextContents(),
        errors,
      });
      throw error;
    }
    await page.locator('#mycellios-loader').waitFor({state:'detached'});
    const band = page.locator('#network');
    assert.equal(await band.locator('#join-network').count(), 1);
    assert.equal(await page.locator('.contribution-entry').count(), 0);
    assert.equal(await band.locator('.home-band-actions :is(a,button)').count(), 1);
    assert.equal(await page.locator('#network .home-mesh[data-running="false"]').count(), 1);
    const mesh = page.locator('#network .home-band-visual canvas');
    assert.equal(await page.locator('#network .home-mesh-toggle').count(), 0);
    const explore = page.getByRole('button', { name: /Explore Engine/i });
    const back = page.getByRole('button', { name: /Back to Agent/i });
    assert(await explore.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight + 1 && box.width >= innerWidth * .9;
    }), 'Explore Engine must be visible on arrival');
    await page.mouse.wheel(0, viewport.height);
    await page.waitForFunction(() => window.scrollY > 0);
    assert.equal(await page.locator('.home.is-engine').count(), 0, 'Scrolling must stay in Agent');
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const prompt=page.locator(".setup-prompt");
    assert.equal(await page.locator('.setup-prompt').count(),1);
    await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{window.setupText=text;}}}));
    for(const [product,path] of [['Agent','/mico.md'],['Engine','/engine.md']]){
      const engine=product==='Engine';
      if (engine) {
        await explore.click();
        await back.waitFor();
        assert.equal(new URL(page.url()).searchParams.get('product'), 'engine');
        assert(await back.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight), 'Agent return missing');
      }
      if (engine) assert.equal(await prompt.locator('.engine-prompt-text').count(),0);
      const text=engine ? 'Connect my app to Mycellios Engine using https://www.mycellios.com/engine.md. Keep my API key private. Test locally and ask before sending data or spending Credits.'
        : 'Set up Mycellios Agent for me:\nhttps://www.mycellios.com/mico.md';
      assert(text.includes('https://www.mycellios.com'+path));
      assert(text.includes('Mycellios '+product));
      if(engine) assert(text.includes('Keep my API key private') && text.includes('ask before sending data or spending Credits'));
      await prompt.getByRole('button',{name:'Copy prompt'}).click();
      assert.equal(await page.evaluate(()=>window.setupText),text);
      await prompt.getByText(engine?'Copied':'Copied. Paste it into your AI agent to get started.',{exact:true}).waitFor();
      assert.equal(await prompt.locator('a').getAttribute('href'),path);
      const marks=await page.locator('.marketing-brand img').evaluateAll(images=>images.map(img=>getComputedStyle(img).filter));
      assert.equal(marks.length,2);
      for(const filter of marks){
        assert(filter.includes('remove-white'),'Brand must retain its transparent cutout');
        assert.equal(filter.includes('invert(1)'),product==='Engine',product+' header and footer logo contrast');
      }
      const guide=await context.request.get(origin+path);
      assert((await guide.text()).startsWith('# Mycellios '+product));
      assert(await prompt.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Setup prompt overflow');
    }
    assert.equal(await page.locator('.engine-swarm').count(),1);
    assert.equal(await page.locator('.engine-swarm button').isVisible(),false);
    const swarm=page.locator('.engine-swarm canvas');
    await page.waitForFunction(()=>document.querySelector('.engine-swarm canvas')?.width===document.querySelector('.engine-swarm canvas')?.height);
    const render=()=>swarm.evaluate(canvas=>canvas.toDataURL());
    const reducedFrame=await render();
    await page.waitForTimeout(120);
    assert(reducedFrame===await render(),'Reduced motion must keep the swarm still');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await swarm.scrollIntoViewIfNeeded();
    await page.waitForFunction(frame=>document.querySelector('.engine-swarm canvas').toDataURL()!==frame,reducedFrame);
    const examplesTop=await page.locator('#engine-uses').evaluate(el=>scrollY+el.getBoundingClientRect().top);
    const desktop=viewport.width>900;
    for(const [fraction,minimum,maximum] of (desktop ? [[.3,1.12,1.45],[.6,1.42,1.7]] : [[.3,1.04,1.18],[.6,1.15,1.3]])){
      await page.evaluate(top=>scrollTo({top,behavior:'instant'}),examplesTop*fraction);
      await page.waitForFunction(min=>{
        const canvas=document.querySelector('.engine-swarm canvas');
        return canvas.getBoundingClientRect().width/canvas.clientWidth>min;
      },minimum);
      const zoom=await swarm.evaluate(canvas=>canvas.getBoundingClientRect().width/canvas.clientWidth);
      assert(zoom<maximum,'Hero zoom grows too quickly at '+fraction+': '+zoom);
    }
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Hero zoom causes horizontal overflow');
    await page.evaluate(()=>scrollTo({top:0,behavior:'instant'}));
    await page.waitForFunction(()=>{
      const canvas=document.querySelector('.engine-swarm canvas');
      return Math.abs(canvas.getBoundingClientRect().width-canvas.clientWidth)<1;
    });
    await page.getByRole('button',{name:'Pause network animation'}).click();
    const pausedFrame=await render();
    await page.waitForTimeout(120);
    assert(pausedFrame===await render(),'Pausing must freeze the Engine hero');
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await page.locator('#examples').count(),0);
    assert.equal(await page.locator('#engine').count(),1);
    assert.deepEqual(await page.locator('.engine-opening nav a').evaluateAll(links=>links.map(a=>a.hash)),
      ['#engine-uses','#build-api','#engine-models','#mycelium']);
    const uses=page.locator('#engine-uses');
    assert.equal(await uses.locator('.engine-use').count(),5);
    for(const name of ['Generate images','Generate video']){
      const example=uses.locator('.engine-use').filter({has:page.getByRole('heading',{name,exact:true})});
      assert(await example.locator('svg').first().isVisible(),name+' illustration missing');
    }
    assert.match(await uses.innerText(),/external providers.*Credits/i);
    assert.equal(await uses.locator('a[href="/pricing"]').count(),1);
    const api=page.locator('#build-api');
    assert.equal(await api.locator('pre,code,.api-quick-start').count(),0);
    assert.equal(await api.locator('a[href="/engine.md"]').count(),1);
    assert.equal(await api.getByRole('button').count(),1);
    assert.equal(await page.locator('#engine-models a[href="/pricing"]').count(),1);
    const marks=page.locator('#engine-models img');
    assert.equal(await marks.count(),4);
    await marks.evaluateAll(images=>Promise.all(images.map(image=>image.decode())));
    for(const brand of ['qwen','meta','zai','openai']){
      const logo=page.locator(`#engine-models img[src$="/${brand}.svg"]`);
      assert(await logo.isVisible(),'Missing Engine mark '+brand);
    }
    const modelIndex=await page.locator('#engine-models span').allTextContents();
    for(const name of ['Llama','Qwen3','Qwen3-MoE','GLM-4.5-MoE','Whisper Small','Kokoro','Qwen3 Embedding']){
      assert(modelIndex.includes(name),'Engine missing model '+name);
    }
    for(const section of ['#engine-models','#engine-uses']){
      assert(await page.locator(section).evaluate(el=>el.scrollWidth<=el.clientWidth+1),section+' overflow');
    }
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true}));
    await api.getByRole('button',{name:'Copy prompt'}).click();
    await api.getByText(/copy it manually/i).waitFor();
    assert(await api.locator('.engine-prompt-text').isVisible());
    assert.equal(await api.locator('.engine-prompt-text').innerText(),await page.evaluate(()=>window.setupText));
    assert(await api.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Engine prompt overflow');
    const questions=page.locator('#engine-questions details');
    assert.equal(await questions.count(),5);
    await questions.first().locator('summary').press('Enter');
    assert(await questions.first().locator('p').isVisible());
    await back.click();
    await explore.waitFor();
    assert.equal(new URL(page.url()).searchParams.has('product'), false);
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true}));
    await prompt.getByRole('button',{name:'Copy prompt'}).click();
    assert((await prompt.locator('code').textContent()).endsWith('/mico.md'));
    await mesh.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#network .home-band-visual canvas");
      return canvas?.width > 0 && canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data.some(value => value > 0);
    });
    assert.equal(await mesh.evaluate(el => el.clientHeight), await mesh.evaluate(el => el.clientWidth));
    const setup = band.getByRole('button', {name:'Copy setup prompt'});
    await setup.click();
    const manual = await band.locator('code').innerText();
    assert(manual.includes('https://www.mycellios.com/agent') && manual.includes('Earn credits'));
    assert(manual.includes('Only I will press Play'));
    assert(await band.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Manual setup prompt overflow');
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.setupText=text;}}}));
    await setup.click();
    await band.getByRole('button', {name:'Copied'}).waitFor();
    assert.equal(await page.evaluate(()=>window.setupText), manual);
    assert.equal(await band.locator('code').count(), 0);
    await page.evaluate(()=>delete navigator.clipboard);
    const film=page.locator('#examples video#agent');
    await film.waitFor();
    assert.equal(await film.getAttribute('src'),'/assets/landing/micos-at-work.mp4');
    assert(await film.evaluate(async video=>{
      const cover=new Image();
      cover.src=video.poster;
      await cover.decode();
      const {width,height}=video.getBoundingClientRect();
      return video.controls && video.playsInline && !video.autoplay && video.preload==='none'
        && width<=document.documentElement.clientWidth && Math.abs(width-height*16/9)<2;
    }),'Agent film should fit the viewport and play on demand');
    const launch=page.locator('#features');
    const letter=launch.getByRole('article');
    for (const name of ['Planning','Review','Research']) {
      const role=launch.getByRole('button',{name,exact:true});
      await role.click();
      assert.equal(await role.getAttribute('aria-pressed'),'true');
    }
    const subject=letter.getByRole('heading');
    const original=await subject.innerText();
    await letter.getByRole('button',{name:'Ask for a change'}).click();
    assert.notEqual(await subject.innerText(),original);
    const approval=letter.getByRole('button',{name:'Approve',exact:true});
    await approval.press('Enter');
    assert(await letter.getByRole('button',{name:'Approved',exact:true}).evaluate(el=>el===document.activeElement));
    assert.equal(await letter.getByRole('status').innerText(),'Approved');
    await letter.getByRole('button',{name:'Reset'}).click();
    assert.equal(await subject.innerText(),original);
    assert.equal(await letter.getByRole('status').innerText(),'Launch draft');
    await page.emulateMedia({reducedMotion:'no-preference'});
    for (const selector of ['.home-day','.home-choice']) {
      const section=page.locator(selector);
      const moveTo=ratio=>section.evaluate((el,ratio)=>{
        const box=el.getBoundingClientRect();
        window.scrollBy({top:box.top+box.height/2-innerHeight*ratio,behavior:'instant'});
      },ratio);
      const buttons=section.getByRole('button');
      for (const [ratio,index] of [[.75,0],[.5,1],[.25,2],[.5,1]]) {
        await moveTo(ratio);
        await section.locator('[aria-pressed="true"]').and(buttons.nth(index)).waitFor({timeout:5000});
        assert.equal(await section.locator('[aria-live]').getAttribute('aria-live'),'off');
      }
      await buttons.first().click();
      await moveTo(.25);
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))));
      assert.equal(await buttons.first().getAttribute('aria-pressed'),'true','Manual selection must take priority');
      assert.equal(await section.locator('[aria-live]').getAttribute('aria-live'),'polite');
      await moveTo(2);
      await page.locator(selector+'[data-manual]').waitFor({state:'detached',timeout:5000});
      await moveTo(.25);
      await section.locator('[aria-pressed="true"]').and(buttons.last()).waitFor({timeout:5000});
    }
    await page.emulateMedia({reducedMotion:'reduce'});
    for (const [selector,options] of [
      ['.home-day',['12:00','18:00','09:00']],
      ['.home-choice',['Local model','Mycellios network','Your provider']],
    ]) {
      const chapter=page.locator(selector);
      const result=chapter.locator('[aria-live]');
      if (selector === '.home-choice') {
        for (const benefit of [/your API key/i, /on your own computer/i, /shared computing power/i]) {
          assert(await chapter.getByRole('button').getByText(benefit).isVisible(), 'Compare all model connections at once');
        }
      }
      const selected=chapter.locator('[aria-pressed="true"]');
      const beforeScroll=await selected.innerText();
      await chapter.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))));
      assert.equal(await selected.innerText(),beforeScroll,'Reduced motion keeps the selected option');
      for (const name of options) {
        const previous=await result.innerText();
        const option=chapter.getByRole('button',{name});
        await option.click();
        assert.equal(await option.getAttribute('aria-pressed'),'true');
        assert.equal(await chapter.locator('button[aria-pressed="true"]').count(),1);
        assert(await option.evaluate(el=>el.getBoundingClientRect().height>=44),'Small touch target in '+selector);
        assert.notEqual(await result.innerText(),previous);
        assert(await chapter.evaluate(el=>el.scrollWidth<=el.clientWidth+1),selector+' overflow');
      }
    }
    const chatDemo = page.locator('#mico-chat');
    const trip = chatDemo.getByRole('group', {name:/London.*Brighton/});
    await trip.getByRole('button', {name:/09:40/}).click();
    assert.match(await chatDemo.getByRole('status').innerText(), /09:40/);
    await chatDemo.getByRole('button', {name:/09:10/}).click();
    await chatDemo.getByRole('button', {name:/change time/i}).click();
    assert.match(await trip.getByRole('button', {pressed:true}).innerText(), /09:25/);
    const action = chatDemo.getByRole('status');
    assert.match(await action.innerText(), /09:25/);
    const demoUrl = page.url();
    await chatDemo.getByRole('button', {name:/add it/i}).click();
    assert.match(await action.innerText(), /Added to Calendar.*09:25/);
    assert.equal(page.url(), demoUrl, 'Example approval stays on the landing page');
    assert(await chatDemo.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Chat example overflow');
    await chatDemo.getByRole('button', {name:/replay/i}).click();
    assert.match(await action.innerText(), /09:10/);
    const micos = chatDemo.getByRole('group', {name:'Choose a Mico'});
    assert.equal(await micos.getByRole('button').count(), 3);
    for (const [name, file] of [['Fern','Lunch menu.pdf'], ['Dot','Print brief.pdf'], ['Pip','Visit plan.pdf']]) {
      await micos.getByRole('button', {name}).click();
      assert.equal(await micos.getByRole('button', {name, pressed:true}).count(), 1);
      assert.equal(await chatDemo.locator('.mc-user').count(), 2);
      assert((await chatDemo.innerText()).includes(file), name+' file missing');
      assert(await chatDemo.evaluate(el => el.scrollWidth <= el.clientWidth + 1), name+' chat overflow');
    }
    assert.equal(await chatDemo.getByRole('button', {name:'Pause demo'}).count(), 0);
    if (viewport.width === 1440) {
      await page.emulateMedia({reducedMotion:'no-preference'});
      await chatDemo.getByRole('button', {name:'Replay'}).click();
      await page.waitForFunction(() => document.querySelector('#mico-chat .mc-draft')?.textContent.startsWith('Find'));
      await chatDemo.getByRole('button', {name:'Pause demo'}).click();
      const draft = chatDemo.locator('.mc-draft');
      const pausedText = await draft.innerText();
      await page.waitForTimeout(200);
      assert.equal(await draft.innerText(), pausedText);
      await chatDemo.getByRole('button', {name:'Resume demo'}).click();
      const messages = chatDemo.locator('.mc-user');
      assert.equal(await messages.first().innerText(), 'Find a train to Brighton.');
      await page.waitForFunction(() => document.querySelector('#mico-chat .mc-draft')?.textContent.startsWith('Before'));
      assert.equal(await chatDemo.locator('.mc-question').innerText(), 'When do you need to arrive?');
      assert.equal(await messages.nth(1).innerText(), 'Before the 11 AM tour.');
      await page.waitForFunction(() => document.querySelector('#mico-chat .mc-reply')?.textContent.startsWith('These'));
      await chatDemo.locator('.mc-result').waitFor();
      assert.equal(await chatDemo.locator('[data-ready=false]:visible').count(), 0);
      await chatDemo.getByRole('button', {name:'Add it'}).waitFor();
      await page.emulateMedia({reducedMotion:'reduce'});
      await chatDemo.getByRole('button', {name:'Add it'}).waitFor();
    }
    await page.getByRole('button',{name:'Choose a download platform',exact:true}).first().click();
    const menu=page.locator('#agent-download-platforms');await menu.waitFor();
    for(const [name,id] of [['macOS · Apple silicon','macos-arm64'],['macOS · Intel','macos-x64'],['Windows','windows-x64'],['Linux · DEB','linux-x64'],['Linux · RPM','fedora-x64']]){
      const link=menu.getByRole('menuitem',{name:new RegExp('^'+name)});
      assert.equal(await link.count(),1,name);await link.locator('svg').first().waitFor();assert.equal(await link.locator('svg').count(),1,name);
      assert.equal(await link.getAttribute('href'),`/downloads/desktop/latest/${id}`,'An already open page must resolve the newest verified installer');
      assert.equal(await link.getAttribute('download'),null,'Do not pin an old filename across a release');
    }
    // The final option must be clickable even when it extends past the hero.
    await menu.getByRole('menuitem').last().click({ trial: true, timeout: 4000 });
    await page.keyboard.press('Escape');await menu.waitFor({state:'detached'});
    await page.waitForLoadState('networkidle');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'Horizontal overflow');
    assert.equal(await page.locator('#engine').count(),0,'Agent must not repeat the Engine walkthrough');
    assert.equal(await page.locator('#mycelium').count(),0,'The peer stream belongs to Engine');
    assert.equal(await page.locator('.engine-section,.api-quick-start').count(),0,'Engine content leaked into Agent');
    await page.goto(origin+'/#mycelium');
    await page.locator('#mycellios-loader').waitFor({state:'detached'});
    const peers=page.locator('.home.is-engine #mycelium');
    await peers.locator('#network').waitFor();
    const wave=peers.locator('canvas.peer-stream');
    await page.locator('.engine-opening').waitFor();
    await wave.scrollIntoViewIfNeeded();
    const waveFrame=()=>wave.evaluate(el=>el.toDataURL());
    const waitForWaveChange=previous=>page.waitForFunction(
      image=>document.querySelector('#mycelium canvas.peer-stream').toDataURL()!==image,previous);
    const waitForWaveSize=()=>page.waitForFunction(()=>{
      const canvas=document.querySelector('#mycelium canvas.peer-stream');
      const width=Math.min(3200,Math.round(canvas.clientWidth*Math.min(devicePixelRatio,2)));
      return width>0 && canvas.width===width && canvas.height===Math.round(width/5);
    });
    await waitForWaveSize();
    assert(await wave.evaluate(el=>el.clientWidth===el.closest('main').clientWidth &&
      el.getContext('2d').getImageData(0,0,el.width,el.height).data.some((v,i)=>i%4===3 && v>0)),
      'The full-width peer wave must be painted');
    const fixedWave=await waveFrame();
    await page.waitForTimeout(180);
    assert(fixedWave===await waveFrame(),'Reduced motion must freeze the peer wave');
    assert.equal(await peers.locator('button').count(),0);
    await page.emulateMedia({reducedMotion:'no-preference'});
    const pauseWave=peers.getByRole('button',{name:'Pause peer animation'});
    await pauseWave.waitFor();
    await waitForWaveChange(fixedWave);
    await pauseWave.click();
    const playWave=peers.getByRole('button',{name:'Play peer animation'});
    await playWave.waitFor();
    const pausedWave=await waveFrame();
    await page.waitForTimeout(180);
    assert(pausedWave===await waveFrame(),'Pausing must freeze both traces and nodes');
    await page.evaluate(()=>scrollTo({top:0,behavior:'instant'}));
    await page.setViewportSize({...viewport,width:viewport.width-24});
    await wave.scrollIntoViewIfNeeded();
    await waitForWaveSize();
    const resizedWave=await waveFrame();
    await page.waitForTimeout(180);
    assert(resizedWave===await waveFrame(),'Manual pause must survive resize and scroll');
    await playWave.click();
    await waitForWaveChange(resizedWave);
    await page.setViewportSize(viewport);
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await peers.locator('a[href="/earn"]').count(),1);
    assert.equal(await peers.locator('a[href="/network"]').count(),1);
    assert.equal(await page.locator('.home-live-art,.home-undergrowth,.home-mesh,#mycelium img,#engine img:not([src^="/assets/landing/engine-devices/"])').count(),0);
    assert(await peers.evaluate(el=>el.scrollWidth<=el.clientWidth+2),'Peer section overflow');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.goto(origin+'/?product=engine#engine');
    await page.locator('#engine .journey-input').waitFor();
    await page.locator('#engine').evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await page.waitForFunction(()=>document.querySelector('#engine .journey-location')?.dataset.stage==='1');
    await page.getByRole('button',{name:'Pause Engine walkthrough'}).click();
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.goto(origin+'/#engine');
    const engine=page.locator('.home.is-engine #engine');
    await engine.evaluate(el=>el.scrollIntoView({block:"start",behavior:"instant"}));
    const illustration=engine.locator('.engine-art');
    const nodeArt=illustration.locator('.journey-device img');
    await nodeArt.first().waitFor({state:'attached'}); // EngineStage loads after its section mounts.
    assert.equal(await nodeArt.count(),3);
    await nodeArt.evaluateAll(images=>Promise.all(images.map(img=>img.decode())));
    assert(await illustration.evaluate(el=>[el,...el.querySelectorAll('.journey-device')].every(
      panel=>getComputedStyle(panel).backgroundColor==='rgba(0, 0, 0, 0)'
    )),'The walkthrough and device buttons should share the page background');
    assert.equal(await page.locator('.model-demo').count(),0,'Avoid a duplicate walkthrough');
    const example=engine.locator('.journey-example');
    assert.equal(await engine.locator('.journey-input').inputValue(),'Plan dinner for six.');
    await example.click();
    assert.equal(await engine.locator('.journey-input').inputValue(),'Suggest a picnic lunch.');
    const activeRoute=()=>engine.locator('.journey-location').evaluate(el=>Number(el.dataset.stage));
    assert.equal(await activeRoute(),0);
    assert(await engine.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Engine walkthrough overflow');
    const options=engine.locator('.engine-options button');
    const wordCount=()=>engine.locator('[data-word]').evaluateAll(words=>
      words.filter(word=>getComputedStyle(word).opacity==='1').length);
    await engine.locator('.journey-send').click();
    assert.equal(await engine.locator('#engine-explanation h3').textContent(),'The computers share the work');
    assert.equal(await wordCount(),0);
    assert.equal(await activeRoute(),1);
    for (const [index,city,count] of [[0,'New York',5],[1,'Berlin',20],[2,'Singapore',34]]) {
      await engine.locator('.journey-device').nth(index).click();
      assert.equal(await engine.locator('.journey-location').textContent(),city);
      assert.equal(await engine.locator('.device-meter [data-lit=true]').count(),count);
    }
    await options.nth(2).click();
    assert.equal(await activeRoute(),2);
    assert.equal(await wordCount(),7,'Manual reply must be complete');
    assert.equal(await engine.locator('.device-meter [data-lit=true]').count(),36);
    assert.equal(await engine.locator('.journey-device[data-complete=true]').count(),3);
    assert.match(await engine.locator('.journey-answer').textContent(),/hummus/);
    assert.equal(await engine.locator('.engine-play').count(),0);
    const still=await engine.innerHTML();
    await page.waitForTimeout(150);
    assert(still===await engine.innerHTML(),'Reduced motion must freeze the scene');
    assert(await engine.evaluate(el=>el.parentElement.offsetHeight<=el.offsetHeight+1),'Reduced motion skips the hold');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.locator('#shared-model').evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
    const previousY=await page.evaluate(()=>scrollY);
    await page.mouse.move(viewport.width/2,viewport.height/2);
    await page.mouse.wheel(0,260);
    await page.waitForFunction(y=>scrollY>y+200,previousY);
    const held=await engine.boundingBox();
    assert(held.y>=await page.locator('header').first().evaluate(el=>el.getBoundingClientRect().bottom)-1 && held.y+held.height<=viewport.height+1,'The full walkthrough should stay in view');
    await page.mouse.wheel(0,viewport.height);
    await page.waitForFunction(y=>scrollY>y,previousY+viewport.height);
    assert(held.y-(await engine.boundingBox()).y>200,'Continued scrolling releases the walkthrough');
    assert.equal(await wordCount(),7,'Scrolling must not rewind the reply');
    await engine.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await options.nth(1).click();
    await engine.getByRole('button',{name:'Play Engine walkthrough'}).click();
    await page.waitForFunction(()=>document.querySelector('#engine .journey-location')?.textContent.includes('New York'));
    await engine.getByRole('button',{name:'Pause Engine walkthrough'}).click();
    const globeProgress=await engine.locator('.journey-progress').getAttribute('style');
    await page.waitForTimeout(200);
    assert.equal(await engine.locator('.journey-progress').getAttribute('style'),globeProgress,'Globe must pause');
    await engine.getByRole('button',{name:'Play Engine walkthrough'}).click();
    for (const count of [10,30]) {
      await page.waitForFunction(n=>document.querySelectorAll('#engine .device-meter [data-lit=true]').length===n &&
        document.querySelector('#engine .journey-nodes')?.textContent.includes('Sending') &&
        document.querySelector('#engine .journey-nodes')?.textContent.includes('Receiving'),count);
    }
    await page.waitForFunction(()=>document.querySelector('#engine .journey-location')?.textContent.includes('Singapore'));
    await engine.getByRole('button',{name:'Pause Engine walkthrough'}).click();
    const frozen=await engine.innerHTML();
    await page.waitForTimeout(180);
    assert(frozen===await engine.innerHTML(),'Pause must stop the network and reply');
    await engine.getByRole('button',{name:'Play Engine walkthrough'}).click();
    await page.waitForFunction(()=>document.querySelector('#engine [data-word]')?.style.opacity==='1');
    assert(await wordCount()<7,'Reply should appear progressively');
    await page.waitForFunction(()=>document.querySelectorAll('#engine [data-word][style*="opacity: 1"]').length===7);
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.deepEqual(errors,[],'Compiled landing raised a browser error');
    const fallback=await context.newPage();
    await fallback.addInitScript(()=>{
      const getContext=HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext=function(...args){
        if(this.matches('#engine canvas, canvas.peer-stream')){ this.dataset.unavailable='true'; return null; }
        return getContext.apply(this,args);
      };
    });
    await fallback.goto(origin+'/#shared-model');
    await fallback.locator('.engine-opening').waitFor();
    assert.equal(await fallback.locator('.engine-links a').first().evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(250, 248, 244)');
    await fallback.locator('#engine .journey-still').waitFor();
    assert(await fallback.locator('#engine').evaluate(el=>el.getBoundingClientRect().top<innerHeight),'Legacy devices link must reach the merged walkthrough');
    await fallback.getByRole('button',{name:/3\s*Reply/}).click();
    assert.equal(await fallback.locator('#engine-explanation h3').textContent(),'You get one reply');
    await fallback.locator('#mycelium svg.peer-stream').waitFor();
    assert.equal(await fallback.locator('#mycelium svg.peer-stream path[d*="C"]').count(),46);
    assert.equal(await fallback.locator('#mycelium button').count(),0);
    await fallback.close();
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
    const pausedAvatar = await avatar.evaluate(el=>el.style.transform);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.equal(await avatar.evaluate(el=>el.style.transform),pausedAvatar,"Paused Mico moved");
    await earnMint.getByRole("button",{name:"Resume example"}).click();
    await earn.locator('.earn-mint[data-state="running"]').waitFor();
    await page.waitForFunction(previous=>document.querySelector(".earn-mint .mico-avatar").style.transform!==previous,pausedAvatar);
    await page.emulateMedia({reducedMotion:"reduce"});
    await earn.locator('.earn-mint[data-state="static"]').waitFor();
    assert.equal(await earnMint.getByRole("button").count(),0);
    for(const id of ['build-api','engine-uses','engine-models','engine-questions']){
      await page.goto(`${origin}/#${id}`);
      const section=page.locator('.home.is-engine #'+id);
      await section.waitFor();
      await page.waitForFunction(id=>{
        const top=document.getElementById(id).getBoundingClientRect().top;
        return top>=0 && top<innerHeight && (top<120 || scrollY+innerHeight>=document.documentElement.scrollHeight-1);
      },id);
    }
    assert.equal(await api.getByRole('button',{name:'Copy prompt'}).count(),1);
    await page.goto(`${origin}/guides/`);
    const guideCover=await cover(page.locator('.guide-shelf'));
    const directory=page.locator('.guide-shelf a');
    assert(await directory.count()>=20);
    const categories=page.locator('.guide-tools select');
    if(await categories.isVisible()) await categories.selectOption('dev');
    else await page.getByRole('button',{name:'Developers',exact:true}).click();
    await page.getByRole('searchbox',{name:'Search guides'}).fill('Python');
    assert.equal(await directory.count(),1);
    await page.getByRole('button',{name:'Clear filters'}).click();
    await page.locator('.guide-language').click();
    await page.locator('.guide-shelf a').first().click();
    await page.locator('#step-1').waitFor();
    assert.equal(await page.locator('.marketing-shell').getAttribute('lang'),'es');
    assert.equal(await cover(page.locator('.field-hero')),guideCover);
    await page.locator('.guide-article img').evaluate(img=>img.decode());
    await page.locator('#step-1 button[aria-pressed]').click();
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copiedExample=text;}}}));
    await page.locator('.guide-example button').click();
    assert.equal(await page.evaluate(()=>window.copiedExample),await page.locator('.guide-example p').textContent());
    await page.goto(`${origin}/guides/`);
    await page.locator('.guide-feature').click();
    await page.locator('#step-2').waitFor();
    assert.equal(new URL(page.url()).hash,'#step-2');
    await page.waitForFunction(()=>Math.abs(document.getElementById("step-2").getBoundingClientRect().top)<90);
    assert.equal(await page.locator('#step-1 button[aria-pressed]').getAttribute('aria-pressed'),'true');
    await page.locator('#step-1 button[aria-pressed]').click();
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Guide overflow');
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
  console.log(JSON.stringify({passed:true,compiledChunks:true,desktopAndMobile:true,platformPicker:true,changelogArchive:true,earn:true,setupPrompts:true,guides:true,comparisons:true,integrations:true,illustrations:true,externalRequestsBlocked:true,modelsCalled:0}));
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
