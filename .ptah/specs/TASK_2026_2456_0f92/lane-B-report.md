# Batch B complete

## Changed files

Under `libs/frontend/command-center/src/lib/scene/`

- `node-look.ts` and `node-look.spec.ts` define nine looks, glyphs, theme values, phase, motion, halo drawing and tests.
- `sprite-cache.ts` and `sprite-cache.spec.ts` implement signature-checked body reuse, shared halos, eviction, dimming, static status art and ownership. The voice halo and logo lifecycle remain supported.
- `command-scene-status.ts` and `command-scene-status.spec.ts` retain dynamic work arcs, clip around badges, freeze the elapsed fraction and distinguish voice patterns.

Loaded angular-developer, angular-frontend-patterns and ui-ux-designer. The project uses Angular 22.2.7. No missing skills.

## Decisions

- Derive kind and persistence from `request.node` on every lookup. Separate request flags could disagree with a changed tab ID. Unknown children always show CS or CC per §9. Other states retain provider art when available. This can be changed in resolveSprite.
- Reuse the final surface for opaque discs and allocate a temporary disc only for dimmed nodes. This avoids an extra full-size canvas while preserving the prototype pixels. The allocation choice is local to bake.
- Use exact reduced halo factors from §4 instead of rounding the prototype's intermediate wave samples. Use a WeakMap keyed by snapshot to sample one timestamp on the first reduced running paint. Replacing the snapshot refreshes it. This avoids changing the renderer's snapshot interface.
- The badge exclusion radius scales with the body per §4. The prototype uses a fixed 11 px radius. At scale 1 they agree.

## Batch C handoff and shims

- Remove the deprecated no-op `drawWaitingHalo` export and renderer import/call when installing the halo pass. The old paint and waitingHaloAlpha are gone.
- `SpriteRequest.inks` is optional for the old component. Pass resolved inks and make it required when converting callers and fixtures. Silver and glyph default to `NODE_THEMES[theme]` and accept overrides. Pass the same request to `cache.get` and `cache.getHalo` before pruning by live IDs. Size is the diameter.
- `drawStatus(context,node,time,snapshot,scale = 1)` defaults to 1 for the existing caller. Pass the common body scale including hover. Add rect, moveTo and clip to renderer mocks. Use a stable snapshot object across reduced paints.
- Keep breathScale as requested. It retains phase zero for existing callers. For the new passes use `motionOf(look,time,nodePhase(id),reducedMotion,breathingDepthFactor(runningCount))` returning `{ f, sc }`. Use `drawHalo(ctx,image,x,y,r,look,theme,motion,hoverMix,selectedOrPinned)` and body scale `motion.sc * (1 + .04 * hoverMix)`. Remove renderer ownership, CS text and whole-sprite alpha to avoid double painting. No other compatibility exports.
- Batch E can use NODE_THEMES, STATE_LOOK, DARK_HALO_CAP and BOOST_MAX. Renderer scheduling, full frame budgets, plate names, contrast sweep and integrated Electron screenshots remain with the assigned batches.

## Verification

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/scene/{node-look,sprite-cache,command-scene-status}.spec.ts` exited 0. Three suites and 28 tests passed. Includes 25 warm completed blits with zero gradients, no blur/filter and zero dynamic status strokes, and 50 dynamic strokes for 25 running nodes. The clip path is separate from status strokes.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` exited 0.
- `npx eslint libs/frontend/command-center/src/lib/scene/{node-look,sprite-cache,command-scene-status}{,.spec}.ts` exited 0. ESLint skipped @nx/enforce-module-boundaries for all six files because no cached ProjectGraph was available.
- ptah_get_diagnostics reported no diagnostics in the six requested files, 23 errors in sibling files, including ResizeObserverEntry casts in command-center-page.component.spec.ts.
- Inspected dark.png and light.png and the rendered Chromium state strip. Compared every RGBA channel of child bodies and halos with prototype bodySprite and haloSprite at radius 29, DPR 2, silver palette and CC/CS marks. Zero differences across all nine states in each theme.
- Jest uses a counting canvas mock. Real pixel assertions run separately in Chromium because the mock has no rasterizer. The standalone probe below passed in both themes. Lens alpha was 0.52157 unknown and 0.81961 cancelled. Independent magenta mutations yielded 535 dark and 630 light silver pixels, plus 16 glyph pixels in each theme.

## Repeatable pixel test

Run from the worktree root. The probe uses the prototype's silver palette and a provider-free child. It transpiles the two canvas modules in memory.

```sh
node <<'JS'
const {chromium}=require('@playwright/test');
const {readFileSync}=require('node:fs');
const {pathToFileURL}=require('node:url');
const src=['node-look','sprite-cache'].map(file=>
  readFileSync('libs/frontend/command-center/src/lib/scene/'+file+'.ts','utf8')
    .replace(/^import [^;]+;/gm,'').replace(/^export /gm,'')
).join('\n');
const code=require('esbuild').transformSync(src,{loader:'ts'}).code;
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:chromium.executablePath()});
 try {
 const page=await browser.newPage();
 await page.goto(pathToFileURL('.ptah/specs/TASK_2026_2456_0f92/prototype/index.html').href);
 console.log(await page.evaluate('(()=>{'+code+`
const output=[];
const sprites=new SpriteCache(()=>document.createElement('canvas'));
for(const theme of ['dark','light']){
 const colors=NODE_THEMES[theme];
 const req={node:{kind:'child',id:'1',state:'unknown',label:'Child',providerId:null},theme,inks:colors.ink,paletteName:'silver',size:58,dpr:2};
 const [lit,mid,dark,rim]=PAL[theme].silver;
 req.palette={lit,mid,dark,rim};
 const data=cv=>cv.getContext('2d').getImageData(0,0,cv.width,cv.height).data;
 const mag=cv=>data(cv).reduce((n,r,i,a)=>n+Number(i%4===0&&r===255&&a[i+1]===0&&a[i+2]===255&&a[i+3]>0),0);
 const base=sprites.get(req);
 if(mag(base)) throw Error('base magenta');
 for(const key of ['silver','glyph']){
 req[key]='#ff00ff';
 const changed=sprites.get(req),count=mag(changed);
 if(!count||changed===base)throw Error(key);
 output.push([theme,key,count]);
 delete req[key];
 }
 for(const state of ['unknown','cancelled']){
 req.node.state=state;
 const cv=sprites.get(req),c=cv.width/2;
 const alpha=cv.getContext('2d').getImageData(c,c-.45*29*req.dpr,1,1).data[3]/255;
 if(Math.abs(alpha-(state==='unknown'?.52:.82))>.02)throw Error(state);
 output.push([theme,state,alpha]);
 }

}
return output;
})()`));
 } finally {await browser.close()}
})()
JS
```

