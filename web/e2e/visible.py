# Fails if any section at 390px has content that takes no space, is clipped or is painted outside the page.
import os, time
URL = os.environ.get("E2E_URL", "http://localhost:5173")
new_tab("about:blank")
cdp("Page.enable")
cdp("Emulation.setDeviceMetricsOverride", width=390, height=900, deviceScaleFactor=1, mobile=True)
CHECK = """(() => [...document.querySelectorAll('main section, main aside, main .lead, main .steps, main form')].map(s => {
  const els = [...s.querySelectorAll('h2,h3,p,dt,dd,li,th,td,button,a,label,input')].filter(e => !e.closest('.sr') && !e.matches('.sr') && e.textContent.trim().length + (e.tagName === 'INPUT'));
  const hidden = els.filter(e => { const r = e.getBoundingClientRect(), c = getComputedStyle(e);
    return !(r.width > 0 && r.height > 0) || c.visibility === 'hidden' || +c.opacity === 0 || r.right > 391 || r.left < -1 || r.bottom + scrollY > document.documentElement.scrollHeight + 1; });
  return (s.querySelector('h1,h2')?.textContent || s.className).slice(0, 48) + ' | items ' + els.length + ' | hidden ' + hidden.length
    + ' | height ' + Math.round(s.getBoundingClientRect().height) + (hidden.length ? ' | ' + hidden.slice(0, 3).map(e => e.tagName + ':' + e.textContent.slice(0, 30)).join('; ') : '');
}).join('\\n'))()"""
for route in ["", "try", "desk"]:
    cdp("Page.navigate", url=URL + "/#/" + route)
    time.sleep(2)
    js("location.reload()")
    time.sleep(12 if route == "desk" else 6)
    print("== /" + route)
    print(js(CHECK))
    if route == "try":
        js("[...document.querySelectorAll('main button')].find(b => b.textContent.trim() === 'Classic asset with freeze').click()")
        time.sleep(6)
        print("== /try classic")
        print(js(CHECK))
        js("sessionStorage.clear()")
cdp("Emulation.clearDeviceMetricsOverride")
