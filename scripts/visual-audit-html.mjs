import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"

const VIEW_CATALOG = [
	{ group: "Play", label: "Library", id: "play" },
	{ group: "Play", label: "Notifications", id: "play__notif-popover" },
	{ group: "Play", label: "Running processes", id: "play__proc-popover" },
	{ group: "Play", label: "View filters", id: "play__view-popover" },
	{ group: "Play", label: "More menu", id: "play__mobile-more" },
	{ group: "Play", label: "New instance", id: "instances-new" },
	{ group: "Play", label: "Import instance", id: "instances-new__import" },
	{ group: "Instance", label: "Mods · Running", id: "inst-mods-running" },
	{ group: "Instance", label: "Mods · Stopped", id: "inst-mods-stopped" },
	{ group: "Instance", label: "Available updates", id: "inst-mods__updates-dialog" },
	{ group: "Instance", label: "Bulk actions", id: "inst-mods__bulk-bar" },
	{ group: "Instance", label: "Logs", id: "inst-logs" },
	{ group: "Instance", label: "Log files", id: "inst-logs__files" },
	{ group: "Instance", label: "Worlds", id: "inst-worlds" },
	{ group: "Instance", label: "Settings · Running", id: "inst-settings-running" },
	{ group: "Instance", label: "Settings · Stopped", id: "inst-settings-stopped" },
	{ group: "Instance", label: "Settings · Scrolled", id: "inst-settings-stopped__scrolled" },
	{ group: "Instance", label: "Unsaved changes", id: "inst-settings__dirty-bar" },
	{ group: "Instance", label: "Version", id: "inst-version" },
	{ group: "Instance", label: "Export files", id: "inst-export" },
	{ group: "Instance", label: "Export · Scrolled", id: "inst-export__scrolled" },
	{ group: "Servers", label: "Server list", id: "servers" },
	{ group: "Servers", label: "Overview", id: "srv-overview" },
	{ group: "Servers", label: "Overview · Scrolled", id: "srv-overview__scrolled" },
	{ group: "Servers", label: "Console", id: "srv-console" },
	{ group: "Servers", label: "Players", id: "srv-players" },
	{ group: "Servers", label: "Map", id: "srv-map" },
	{ group: "Servers", label: "Plugins", id: "srv-plugins" },
	{ group: "Servers", label: "Settings", id: "srv-settings" },
	{ group: "Servers", label: "Settings · Scrolled", id: "srv-settings__scrolled" },
	{ group: "Servers", label: "Bedrock packs", id: "srv-bedrock-packs" },
	{ group: "Servers", label: "Remote access", id: "srv-remote" },
	{ group: "Servers", label: "New server", id: "servers-new" },
	{ group: "Servers", label: "Import server", id: "servers-new__import" },
	{ group: "Discover", label: "Modpacks", id: "modpacks" },
	{ group: "Discover", label: "Modpack details", id: "modpack-detail" },
	{ group: "Discover", label: "Versions", id: "modpack-detail__versions" },
	{ group: "Discover", label: "Install drawer", id: "modpack-detail__install-drawer" },
	{ group: "Discover", label: "World library", id: "worlds" },
	{ group: "Discover", label: "Screenshots", id: "screenshots" },
	{ group: "Discover", label: "News", id: "news" },
	{ group: "Discover", label: "Skin catalog", id: "skins" },
	{ group: "Discover", label: "My skins", id: "skins__my-skins" },
	{ group: "Accounts", label: "Add account", id: "accounts-add" },
	{ group: "Accounts", label: "Ely.by sign-in", id: "accounts-add__ely" },
	{ group: "Accounts", label: "Offline sign-in", id: "accounts-add__offline" },
	{ group: "Settings", label: "General", id: "settings" },
	{ group: "Settings", label: "General · Scrolled", id: "settings__scrolled" },
	{ group: "Settings", label: "Appearance", id: "settings-appearance" },
	{ group: "Settings", label: "Appearance · Scrolled", id: "settings-appearance__scrolled" },
	{ group: "Settings", label: "Game", id: "settings-game" },
	{ group: "Settings", label: "Game · Scrolled", id: "settings-game__scrolled" },
	{ group: "Settings", label: "Accounts", id: "settings-accounts" },
	{ group: "Settings", label: "Remove account", id: "settings-accounts__confirm" },
	{ group: "Settings", label: "Remote devices", id: "settings-remote" },
	{ group: "Settings", label: "Remote · Scrolled", id: "settings-remote__scrolled" },
	{ group: "Settings", label: "Language", id: "settings-language" },
	{ group: "Developer", label: "UI lab", id: "ui-test" },
	{ group: "Developer", label: "UI lab · Scrolled", id: "ui-test__scrolled" },
	{ group: "Empty states", label: "Library", id: "empty-play" },
	{ group: "Empty states", label: "Instance mods", id: "empty-inst-mods" },
	{ group: "Empty states", label: "Instance worlds", id: "empty-inst-worlds" },
	{ group: "Empty states", label: "Servers", id: "empty-servers" },
	{ group: "Empty states", label: "Modpacks", id: "empty-modpacks" },
	{ group: "Empty states", label: "Worlds", id: "empty-worlds" },
	{ group: "Empty states", label: "Screenshots", id: "empty-screenshots" },
	{ group: "Empty states", label: "Remote devices", id: "empty-settings-remote" },
	{ group: "Onboarding", label: "Welcome", id: "onboarding-welcome" },
	{ group: "Onboarding", label: "Language", id: "onboarding-language" },
	{ group: "Onboarding", label: "Appearance", id: "onboarding-appearance" },
	{ group: "Onboarding", label: "Gameplay", id: "onboarding-gameplay" },
	{ group: "Errors & 404", label: "Not found (404)", id: "err-not-found" },
	{ group: "Errors & 404", label: "Route crash", id: "err-route-crash" },
	{ group: "Errors & 404", label: "Route crash · Details", id: "err-route-crash__expanded" },
	{ group: "Errors & 404", label: "Root crash", id: "err-root-crash" },
	{ group: "Errors & 404", label: "Root crash · Details", id: "err-root-crash__expanded" },
]

const VIEWPORT_LABELS = new Map([
	[360, "Mobile · 360"],
	[800, "Compact · 800"],
	[1024, "Desktop · 1024"],
	[1280, "Wide · 1280"],
])

const LOCALE_NAMES = new Map([
	["be", "Belarusian"],
	["cs", "Czech"],
	["de", "German"],
	["en", "English"],
	["es", "Spanish"],
	["fr", "French"],
	["hu", "Hungarian"],
	["id", "Indonesian"],
	["it", "Italian"],
	["ja", "Japanese"],
	["kk", "Kazakh"],
	["ko", "Korean"],
	["nl", "Dutch"],
	["pl", "Polish"],
	["pt", "Portuguese"],
	["ro", "Romanian"],
	["ru", "Russian"],
	["sv", "Swedish"],
	["tr", "Turkish"],
	["uk", "Ukrainian"],
	["vi", "Vietnamese"],
	["zh", "Chinese"],
])

const escapeHtml = (value) => {
	return String(value)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
}

const safeScriptJson = (value) => {
	return JSON.stringify(value).replace(/<\//g, "<\\/")
}

const formatViewportButton = (vp) => {
	const preset = VIEWPORT_LABELS.get(vp.w)
	if (preset) {
		return preset
	}
	return `${vp.w} × ${vp.h}`
}

const resolveCompareShot = (compareDir, entry) => {
	if (!compareDir || !existsSync(compareDir)) {
		return null
	}
	const candidates = [resolve(compareDir, "shots"), compareDir]
	const suffix = `__${entry.scenario}__${entry.locale}__${entry.viewport}__${entry.view}.png`
	const shortSuffix = `__${entry.viewport}__${entry.view}.png`

	for (const dir of candidates) {
		if (!existsSync(dir)) {
			continue
		}
		const files = readdirSync(dir)
		const exactMatch = files.find((name) => {
			return name.endsWith(suffix)
		})
		if (exactMatch) {
			return resolve(dir, exactMatch)
		}
		const shortMatch = files.find((name) => {
			return name.endsWith(shortSuffix)
		})
		if (shortMatch) {
			return resolve(dir, shortMatch)
		}
	}
	return null
}

const buildOrderedViewList = (results) => {
	const knownIds = new Set(
		VIEW_CATALOG.map((item) => {
			return item.id
		}),
	)
	const ordered = [...VIEW_CATALOG]
	for (const entry of results) {
		if (!knownIds.has(entry.view)) {
			knownIds.add(entry.view)
			ordered.push({
				group: "Other",
				label: entry.view,
				id: entry.view,
			})
		}
	}
	return ordered
}

const BASE_CSS = `*{box-sizing:border-box}body{margin:0;color:#eeeef6;background:#0e0e14;font:14px system-ui,sans-serif;display:flex;height:100dvh;color-scheme:dark}button,input,select{font:inherit;color:inherit;background:#1f1f2b;border:1px solid #32323e;border-radius:9px;padding:8px 11px;cursor:pointer}button:hover,select:hover{background:#30303f}button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid #bb9afb}aside{width:238px;flex:none;border-right:1px solid #292935;background:#15151e;display:flex;flex-direction:column;padding:19px 12px 0}strong{font-size:17px;display:flex;align-items:center;gap:8px;margin:0 6px 16px}strong:before{content:"";width:17px;height:13px;background:#b89aff;transform:skew(-20deg);border-radius:3px;box-shadow:inset 0 -4px #8762ca}input{width:100%;background:#0f0f16;cursor:text}nav{overflow:auto;scrollbar-width:thin;padding:0 4px 22px 0;margin-top:10px}h3{font-size:10px;letter-spacing:1.4px;text-transform:uppercase;color:#9795ac;margin:16px 9px 6px}nav button{display:flex;width:100%;border:0;background:none;text-align:left;gap:9px;align-items:center;font-size:13px}nav small{color:#88859a;font-variant-numeric:tabular-nums}button[aria-current=true],button[aria-pressed=true]{color:#ddccff;background:#372b50}button[aria-current=true] small{color:#c6a6ff}
main{flex:1;min-width:0;display:flex;flex-direction:column;overflow:auto}header,footer,.controls,.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}header{border-bottom:1px solid #2b2b37;padding:16px 22px;justify-content:space-between}h1{font-size:18px;letter-spacing:-.4px;margin:0 0 3px}p{font-size:12px;color:#a8a6bc;margin:0}.controls{justify-content:center;padding:14px 8px;font-size:13px}.controls button{border:0;background:none;color:#b9b7cc;padding:8px 12px}.controls button[aria-pressed=true]{color:#e7dbff;background:#392c54}.controls button:hover{color:white}.row button{font-size:18px;padding:4px 12px}#counter{font-variant-numeric:tabular-nums;color:#bfbccd;margin:0 6px;font-size:13px}
article{flex:1;display:flex;justify-content:center;align-items:center;gap:18px;padding:6px 18px 20px;background:radial-gradient(ellipse at center,#191825,transparent 70%)}figure{margin:0;min-width:0;max-width:calc(50% - 9px)}article.single figure{max-width:100%}figcaption{text-align:center;color:#b6b3c8;margin-bottom:12px;font-weight:600;font-size:13px}figure+figure figcaption{color:#9ce6c0}img{display:block;border-radius:10px;box-shadow:0 0 0 1px #393746;max-width:100%;max-height:max(280px,calc(100dvh - 266px));cursor:zoom-in;margin:auto}article.single img{max-height:max(320px,calc(100dvh - 224px))}footer{padding:12px 20px;justify-content:space-between;border-top:1px solid #282832;color:#aaa8bb;font-size:12px}
dialog{border:1px solid #3d3b4e;padding:0;background:#14141e;border-radius:14px;max-width:98vw;max-height:97dvh}dialog::backdrop{background:#050509ef}dialog img{max-height:none;max-width:none;cursor:zoom-out}dialog header{position:sticky;top:0;padding:9px;background:#181822}dialog .row{position:sticky;left:9px;max-width:90vw}#menu{display:none}
@media(max-width:900px){#menu{display:block}aside{display:none;position:absolute;inset:0 auto 0 0;z-index:2;box-shadow:0 0 0 100vw #050509aa}aside.open{display:flex}header{padding:12px;gap:6px}h1{font-size:16px}.controls{gap:3px}.controls button{padding:7px}article{padding:8px;gap:10px}footer{padding:12px}}
@media(max-width:670px){article{flex-direction:column;gap:22px;padding-bottom:18px}figure{max-width:100%}img{max-height:none}header{position:sticky;top:0;background:#14141e}.controls{font-size:12px}#counter{margin:0}.row{gap:4px}dialog header{position:sticky}}`

export const generateVisualReviewHtml = ({
	results,
	viewports,
	locale,
	theme,
	navVariant,
	outPath,
	compareDir = null,
}) => {
	const isCompare = Boolean(compareDir)
	const byViewAndVp = new Map()
	for (const entry of results) {
		if (entry.locale !== locale || !entry.shot || !existsSync(entry.shot)) {
			continue
		}
		byViewAndVp.set(`${entry.view}::${entry.viewport}`, entry)
	}

	const orderedMeta = buildOrderedViewList(results)
	const images = []
	const views = []
	let capturedCount = 0

	for (const meta of orderedMeta) {
		const slots = []
		for (const vp of viewports) {
			const entry = byViewAndVp.get(`${meta.id}::${vp.name}`)
			if (!entry) {
				slots.push(null)
				continue
			}

			if (isCompare) {
				const beforeShot = resolveCompareShot(compareDir, entry)
				if (!beforeShot) {
					slots.push(null)
					continue
				}
				const beforeIdx = images.length
				images.push(readFileSync(beforeShot).toString("base64"))
				const afterIdx = images.length
				images.push(readFileSync(entry.shot).toString("base64"))
				slots.push([beforeIdx, afterIdx])
				capturedCount++
			} else {
				const imgIdx = images.length
				images.push(readFileSync(entry.shot).toString("base64"))
				slots.push(imgIdx)
				capturedCount++
			}
		}

		const hasAnyShot = slots.some((slot) => {
			return slot !== null
		})
		if (hasAnyShot) {
			views.push({
				group: meta.group,
				label: meta.label,
				id: meta.id,
				slots,
			})
		}
	}

	const localeLabel = LOCALE_NAMES.get(locale) ?? locale.toUpperCase()
	const controlsHtml = viewports
		.map((vp) => {
			return `<button>${escapeHtml(formatViewportButton(vp))}</button>`
		})
		.join("")
	const sizeLabels = viewports.map((vp) => {
		return `${vp.w} × ${vp.h}`
	})
	const shortcutRange = viewports.length > 1 ? `1–${viewports.length}` : "1"
	const titleText = isCompare ? "Ingot · Visual review" : "Ingot · UI preview"
	const brandText = isCompare ? "Ingot review" : "Ingot preview"
	const footerMeta = `${escapeHtml(localeLabel)} · ${escapeHtml(theme)} · ${escapeHtml(navVariant)} · Mock data`

	const articleHtml = isCompare
		? `<article><figure><figcaption>Before</figcaption><img tabindex="0" role="button" alt="Enlarge before screenshot"></figure><figure><figcaption>After</figcaption><img tabindex="0" role="button" alt="Enlarge after screenshot"></figure></article>`
		: `<article class="single"><figure><img tabindex="0" role="button" alt="Enlarge screenshot"></figure></article>`

	const dialogHeaderHtml = isCompare
		? `<div class="row"><button>Before</button><button>After</button><button id="close">Close ×</button></div>`
		: `<div class="row"><span id="dialog-title"></span><button id="close">Close ×</button></div>`

	const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${titleText}</title>
<style>
${BASE_CSS}
</style>
<aside><strong>${brandText}</strong><input type="search" placeholder="Find a view…" aria-label="Find a view"><nav></nav></aside>
<main><header><button id="menu">Views</button><div><h1></h1><p id="meta"></p></div><div class="row"><span id="counter"></span><button id="prev" aria-label="Previous view">←</button><button id="next" aria-label="Next view">→</button></div></header>
<div class="controls">${controlsHtml}</div>
${articleHtml}
<footer><span>${footerMeta}</span><span>← → Browse views &nbsp; · &nbsp; ${shortcutRange} Resize &nbsp; · &nbsp; Click image for actual size</span></footer></main>
<dialog><header>${dialogHeaderHtml}</header><img alt="Actual size"></dialog>
<script>
const compareMode=${isCompare}
const views=${safeScriptJson(views)}
const images=${safeScriptJson(images)}
const sizes=${safeScriptJson(sizeLabels)}
const get=s=>{return document.querySelector(s)}
const buttons=[...document.querySelectorAll('.controls button')]
const pics=[...document.querySelectorAll('article img')]
const search=get('input'),modal=get('dialog'),nav=get('nav'),sidebar=get('aside')
let current=0,width=0,visible=[],side=0
const render=()=>{
if(!views.length){get('h1').textContent='No screenshots captured';return}
const view=views[current]
const chosen=view.slots[width]!==null?width:view.slots.findIndex(s=>s!==null)
if(chosen===-1)return
get('h1').textContent=view.group+' / '+view.label
get('#meta').textContent=sizes[chosen]+(view.id==='play__mobile-more'?' · Mobile only':'')
get('#counter').textContent=(current+1)+' / '+views.length
buttons.forEach((b,i)=>{b.setAttribute('aria-pressed',i===chosen);b.disabled=view.slots[i]===null;b.hidden=b.disabled})
if(compareMode){
pics.forEach((img,i)=>{img.src='data:image/png;base64,'+images[view.slots[chosen][i]]})
}else{
pics[0].src='data:image/png;base64,'+images[view.slots[chosen]]
}
for(const b of nav.querySelectorAll('button'))b.setAttribute('aria-current',Number(b.value)===current)
nav.querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'})
get('main').scrollTop=0
}
const choose=i=>{current=i;sidebar.classList.remove('open');render()}
const list=()=>{
nav.replaceChildren()
visible=[]
let group=''
views.forEach((view,i)=>{
if(!(view.group+' '+view.label+' '+view.id).toLowerCase().includes(search.value.trim().toLowerCase()))return
visible.push(i)
if(group!==view.group){group=view.group;const heading=document.createElement('h3');heading.textContent=group;nav.append(heading)}
const b=document.createElement('button')
b.value=i
const n=document.createElement('small')
n.textContent=String(i+1).padStart(2,'0')
b.append(n,view.label)
b.onclick=()=>{choose(i)}
nav.append(b)
})
if(!visible.length)nav.textContent='No matching views'
nav.scrollTop=0
}
const step=delta=>{
if(!visible.length)return
const pos=visible.indexOf(current)
if(pos===-1){choose(visible[0]);return}
choose(visible[(pos+delta+visible.length)%visible.length])
}
const zoom=i=>{
side=i
get('dialog img').src=pics[i].src
if(compareMode){
modal.querySelectorAll('.row button').forEach((b,k)=>{if(k<2)b.setAttribute('aria-pressed',i===k)})
}else{
const dt=get('#dialog-title')
if(dt)dt.textContent=get('h1').textContent+' · '+get('#meta').textContent
}
if(!modal.open){modal.showModal();modal.scrollTo(0,0)}
}
get('#next').onclick=()=>{step(1)}
get('#prev').onclick=()=>{step(-1)}
get('#menu').onclick=()=>{sidebar.classList.add('open');search.focus()}
get('main').addEventListener('click',e=>{if(e.target!==get('#menu'))sidebar.classList.remove('open')},true)
buttons.forEach((b,i)=>{b.onclick=()=>{width=i;render()}})
pics.forEach((p,i)=>{
p.onclick=()=>{zoom(i)}
p.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();zoom(i)}}
if(compareMode)modal.querySelectorAll('button')[i].onclick=()=>{zoom(i)}
})
get('#close').onclick=get('dialog img').onclick=()=>{modal.close()}
search.oninput=()=>{list();if(visible.length&&!visible.includes(current))current=visible[0];render()}
document.onkeydown=e=>{
if(e.key==='Escape')sidebar.classList.remove('open')
if(e.target===search){if(e.key==='Enter'&&visible.length)choose(visible[0]);return}
if(modal.open){if(compareMode&&['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();zoom(1-side)}return}
if(e.key==='ArrowLeft')step(-1)
if(e.key==='ArrowRight')step(1)
const idx=Number(e.key)-1
if(/^[1-9]$/.test(e.key)&&idx>=0&&idx<buttons.length&&!buttons[idx].disabled)buttons[idx].click()
}
list()
render()
</script></html>
`

	mkdirSync(dirname(outPath), { recursive: true })
	writeFileSync(outPath, html, "utf8")

	return {
		outPath,
		viewCount: views.length,
		shotCount: capturedCount,
		imageCount: images.length,
		bytes: Buffer.byteLength(html, "utf8"),
	}
}
