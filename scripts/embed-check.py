"""The game inside a locked-down frame, the way chat and file previews show it:
no controller, no storage, no full screen, no wake lock. It must still play.
usage: python3 -I scripts/embed-check.py dist/index.html [shot.png]"""
import json, os, sys
from playwright.sync_api import sync_playwright
src = os.path.abspath(sys.argv[1]); shot = sys.argv[2] if len(sys.argv) > 2 else None
html = open(src, encoding='utf-8').read()
HOST = """<!doctype html><meta name=viewport content="width=device-width"><style>*{margin:0}iframe{border:0;width:100vw;height:100vh;display:block}</style>
<iframe src="/game.html" sandbox="allow-scripts" allow="gamepad 'none'; fullscreen 'none'; screen-wake-lock 'none'; autoplay 'none'"></iframe>"""
bad = []; out = {}
def need(ok, msg):
    if not ok: bad.append(msg)
with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'),
                           # phone emulation halves a frame that runs in its own process, so keep it in this one
                           args=['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--disable-features=IsolateSandboxedIframes'])
    c = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2, is_mobile=True, has_touch=True)
    p = c.new_page(); errs = []
    p.on('pageerror', lambda e: errs.append(str(e)))
    p.route('**/*', lambda r: r.fulfill(content_type='text/html', body=html, headers={'Permissions-Policy': 'gamepad=()'}) if r.request.url.endswith('/game.html')
            else r.fulfill(content_type='text/html', body=HOST) if r.request.url.endswith('/host.html') else r.abort())
    p.goto('http://embed.test/host.html'); p.wait_for_timeout(2000)
    f = next(x for x in p.frames if x.url.endswith('/game.html'))
    out['blocked'] = f.evaluate("""()=>{const t=(g)=>{try{g();return false}catch(e){return e.name}};
      return {gamepad:t(()=>navigator.getGamepads()),storage:t(()=>localStorage.length)}}""")
    need(all(x == 'SecurityError' for x in out['blocked'].values()), f"the frame is not locked down {out['blocked']}")
    out['size'] = f.evaluate("()=>[innerWidth,innerHeight]"); need(out['size'] == [844, 390], f"frame size {out['size']}")
    box = f.locator('#title [data-act=play]').bounding_box()
    p.touchscreen.tap(box['x'] + 60, box['y'] + 20); p.wait_for_timeout(1500)
    look = "()=>{const g=window.__game,s=g.state,q=s&&s.players[0];return {mode:g.mode,time:s?s.time:0,x:q?q.x:0,y:q?q.y:0}}"
    a = f.evaluate(look); need(a['mode'] == 'playing', f'did not start {a}')
    # a thumb on the move stick walks the survivor
    cdp = c.new_cdp_session(p)
    touch = lambda k, pts: cdp.send('Input.dispatchTouchEvent', {'type': k, 'touchPoints': pts})
    touch('touchStart', [{'x': 90, 'y': 310, 'id': 1}])
    for i in range(1, 6): touch('touchMove', [{'x': 90 + i * 9, 'y': 310, 'id': 1}])
    p.wait_for_timeout(1500); z = f.evaluate(look); touch('touchEnd', [])
    out['ran'] = round(z['time'] - a['time'], 2); out['walked'] = round(((z['x'] - a['x']) ** 2 + (z['y'] - a['y']) ** 2) ** .5, 1)
    need(out['ran'] > .3, f"the clock stood still ({out['ran']} s)"); need(out['walked'] > 5, f"the stick moved nobody ({out['walked']} px)")
    if shot: p.screenshot(path=shot)
    b.close()
out['bad'] = bad; out['errorCount'] = len(errs); out['errors'] = sorted(set(errs))[:5]
print(json.dumps(out, indent=1)); sys.exit(1 if bad or errs else 0)
