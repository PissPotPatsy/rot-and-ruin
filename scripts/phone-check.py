"""Phone check in Chrome at 844x390 with touch: pause and light buttons, notch,
vibration, wake lock, 120 Hz pacing, steady steps, menus that fit.
usage: python3 -I scripts/phone-check.py dist/index.html [shots-dir]"""
import json, os, sys
from playwright.sync_api import sync_playwright
src = os.path.abspath(sys.argv[1]); shots = sys.argv[2] if len(sys.argv) > 2 else None
INIT = """
window.__buzz = []; Object.defineProperty(navigator, 'vibrate', { value: (p) => { window.__buzz.push(p); return true; } });
window.__wl = 0; window.__wlOff = 0;
Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => { window.__wl++; const t = new EventTarget(); t.release = async () => { window.__wlOff++; }; return t; } } });
"""
bad = []; out = {}
def need(ok, msg):
    if not ok: bad.append(msg)
with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'),
                           args=['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'])
    c = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2, is_mobile=True, has_touch=True)
    p = c.new_page(); errs = []
    p.on('pageerror', lambda e: errs.append(str(e))); p.add_init_script(INIT)
    cdp = c.new_cdp_session(p)
    p.goto('file://' + src); p.wait_for_timeout(1500)
    pic = lambda n: shots and p.screenshot(path=f'{shots}/{n}.png')

    # 1. every title button is on screen without scrolling, saved run included
    p.evaluate("()=>document.querySelector('#title [data-act=continue]').classList.remove('hidden')")
    fit = p.evaluate("()=>[...document.querySelectorAll('#title [data-act]')].map(e=>{const r=e.getBoundingClientRect();return [e.dataset.act,r.top>=0&&r.bottom<=innerHeight&&r.height>30]})")
    out['titleFits'] = all(x[1] for x in fit); need(out['titleFits'], f'title buttons off screen {fit}')
    p.evaluate("()=>document.querySelector('#title [data-act=continue]').classList.add('hidden')")
    join = p.evaluate("()=>{document.querySelector('#title [data-act=coop]').click();const r=document.querySelector('[data-act=online-join]').getBoundingClientRect();const d=getComputedStyle(document.querySelector('[data-act=coop-start]')).display;document.querySelector('#coop [data-act=back]').click();return {fits:r.top>=0&&r.bottom<=innerHeight,desk:d}}")
    out['joinFits'] = join['fits']; need(join['fits'] and join['desk'] == 'none', f'join button {join}')

    # 2. start with a real tap: the wake lock is asked for
    box = p.locator('#title [data-act=play]').bounding_box()
    p.touchscreen.tap(box['x'] + 60, box['y'] + 20); p.wait_for_timeout(1200)
    p.evaluate("""()=>{const s=window.__game.state,q=s.players[0];q.hp=q.maxHp=1e6;
      window.__keep=setInterval(()=>{q.xp=0;s.pending.length=0},20)}""")
    st = p.evaluate("()=>({mode:window.__game.mode,wl:window.__wl})"); out['start'] = st
    need(st['mode'] == 'playing' and st['wl'] == 1, f'start {st}'); pic('play')
    btn = lambda i: p.evaluate("(i)=>{const b=window.__game.input.touch.buttons.find(b=>b.id===i);return [b.x,b.y]}", i)

    # 3. the light and pause buttons work by tap, and resume works
    on0 = p.evaluate("()=>window.__game.state.players[0].flashlight")
    p.touchscreen.tap(*btn('light')); p.wait_for_timeout(200)
    on1 = p.evaluate("()=>window.__game.state.players[0].flashlight"); out['light'] = [on0, on1]
    need(on0 != on1, 'light button did nothing')
    p.touchscreen.tap(*btn('pause')); p.wait_for_timeout(300)
    need(p.evaluate("()=>window.__game.mode") == 'paused', 'pause button did not pause'); pic('paused')
    t0 = p.evaluate("()=>window.__game.state.tick"); p.wait_for_timeout(300)
    need(p.evaluate("()=>window.__game.state.tick") == t0, 'the night ran on while paused')
    need(p.evaluate("()=>window.__wlOff") == 1, 'a paused solo game keeps the screen on')
    box = p.locator('#pause [data-act=resume]').bounding_box()
    p.touchscreen.tap(box['x'] + 60, box['y'] + 15); p.wait_for_timeout(300)
    need(p.evaluate("()=>window.__game.mode") == 'playing', 'resume failed')

    # 4. buttons: none overlap, all inside, clear of sticks, radar and the notch
    LAY = """()=>{const t=window.__game.input.touch,b=t.buttons,o=[];
      for(let i=0;i<b.length;i++){const q=b[i]; const f=t.frame.strip; if(q.x-q.r<f.x+f.w&&q.x+q.r>f.x&&q.y-q.r<f.y+f.h&&q.y+q.r>f.y)o.push(q.id+'/ammo'); if(q.x-q.r<0||q.x+q.r>innerWidth||q.y-q.r<0||q.y+q.r>innerHeight)o.push('off '+q.id);
        for(let j=i+1;j<b.length;j++){if(Math.hypot(q.x-b[j].x,q.y-b[j].y)<q.r+b[j].r+2)o.push(q.id+'/'+b[j].id)}
        for(const s of [t.move,t.aim]) if(Math.hypot(q.x-s.hx,q.y-s.hy)<q.r+s.r)o.push(q.id+'/stick')}
      return {o,left:t.frame.left,strip:t.frame.strip.x,right:Math.max(...b.map(q=>q.x+q.r)),w:innerWidth}}"""
    for w, h in [(844, 390), (667, 375), (740, 360), (932, 430), (390, 844), (360, 740)]:
        p.set_viewport_size({'width': w, 'height': h}); p.wait_for_timeout(120)
        l = p.evaluate(LAY); need(not l['o'], f'{w}x{h} layout {l["o"]}')
        if (w, h) == (390, 844): p.wait_for_timeout(400); pic('upright')
    p.set_viewport_size({'width': 844, 'height': 390})
    cdp.send('Emulation.setSafeAreaInsetsOverride', {'insets': {'left': 59, 'right': 59, 'bottom': 21}})
    p.evaluate("()=>window.__game.syncViewport()"); p.wait_for_timeout(300)
    l = p.evaluate(LAY); out['notch'] = l; pic('notch')
    need(not l['o'] and l['left'] == 59 and l['strip'] >= 59 and l['right'] <= 844 - 59, f'notch {l}')
    cdp.send('Emulation.setSafeAreaInsetsOverride', {'insets': {'left': 0, 'right': 0, 'bottom': 0}})
    p.evaluate("()=>window.__game.syncViewport()")

    # 5. vibration: a wound buzzes, the option turns it off, a small buzz never cuts a big one
    r = p.evaluate("""()=>{const g=window.__game,q=g.state.players[0];const w=(ms)=>new Promise(r=>setTimeout(r,ms));return (async()=>{
      await w(700); window.__buzz.length=0; g.react([{t:'hurt',x:q.x,y:q.y,dmg:5,player:0}]); const hurt=window.__buzz.length;
      await w(300); g.react([{t:'wave',wave:5,boss:true},{t:'hurt',x:q.x,y:q.y,dmg:5,player:0}]); const boss=window.__buzz.length-hurt;
      g.applySettings({...g.settings,haptics:false}); await w(700); window.__buzz.length=0; g.react([{t:'hurt',x:q.x,y:q.y,dmg:5,player:0}]); const off=window.__buzz.length;
      g.applySettings({...g.settings,haptics:true}); return {hurt,boss,off}})()}""")
    out['buzz'] = r; need(r == {'hurt': 1, 'boss': 1, 'off': 0}, f'buzz {r}')

    # 6. pacing: drive the real loop with 60, 90 and 120 Hz clocks that wobble by 0.8 ms
    p.evaluate("()=>{window.requestAnimationFrame=()=>0}"); p.wait_for_timeout(120)
    r = p.evaluate("""()=>{const g=window.__game,res={};const P=g.pacer.constructor;
      const real=g.renderer.render.bind(g.renderer); let draws=0; g.renderer.render=()=>{draws++};
      for(const hz of [60,90,120]){ g.pacer=new P(); g.last=0; g.acc=0; let t=1e6,seed=7;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;
        const run=(n,cnt)=>{const h=[0,0,0,0];draws=0;const s0=g.state.tick;for(let i=0;i<n;i++){t+=1000/hz;const q=g.state.players[0];q.xp=0;q.hp=1e6;g.state.pending.length=0;g.state.paused=false;g.mode="playing";const a=g.state.tick,d=draws;g.loop(t+(rnd()-.5)*1.6);if(draws>d)h[Math.min(3,g.state.tick-a)]++}
          return {draws,steps:g.state.tick-s0,perDraw:h}};
        run(hz,0); res[hz]=run(hz*10); }
      g.renderer.render=real; return res}""")
    out['pacing'] = r
    need(595 <= r['60']['steps'] <= 605 and r['60']['perDraw'][0] + r['60']['perDraw'][2] <= 2, f'60 Hz {r["60"]}')
    need(890 <= r['90']['draws'] and 590 <= r['90']['steps'] <= 610, f'90 Hz {r["90"]}')
    need(595 <= r['120']['draws'] <= 605 and 595 <= r['120']['steps'] <= 605, f'120 Hz {r["120"]}')

    # 7. the fallback: a slow phone steps down and stays; a 30 fps cap gives the picture back
    r = p.evaluate("""()=>{const Q=window.__game.renderer.qualityFallback.constructor;const run=(q,s,ms)=>{let up=0,last=q.stage;for(let t=0;t<s;t+=ms(q)/1000){q.update(ms(q)/1000,0,20,true);if(q.stage!==last){up++;last=q.stage}}return {stage:q.stage,changes:up}};
      const slow=run(new Q(),60,q=>[30,20,16.7][q.stage]); const capped=run(new Q(),60,q=>33.3); const fine=run(new Q(),60,q=>16.7);
      const desk=new Q(); for(let i=0;i<600;i++)desk.update(.033,0,20); return {slow,capped,fine,desk:desk.stage}}""")
    out['fallback'] = r
    need(r['slow']['stage'] >= 1 and r['slow']['changes'] <= 8, f'slow phone {r["slow"]}')
    need(r['capped'] == {'stage': 0, 'changes': 2}, f'30 fps cap {r["capped"]}')
    need(r['fine'] == {'stage': 0, 'changes': 0} and r['desk'] == 0, f'fine {r}')
    b.close()
out['bad'] = bad; out['errors'] = errs
print(json.dumps(out, indent=1)); sys.exit(1 if bad or errs else 0)
