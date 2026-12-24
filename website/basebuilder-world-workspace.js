import * as THREE from "three";
import { LOCAL_WORLD } from "./world/local-config.js";
import { createWorldLayer, readWorldDataset } from "./world/world-layer.js";
import { uePoint, worldPoint } from "./world/world-transforms.js";
import { projectNavigation } from "./basebuilder-project.js";
import { createWorldOverview } from "./world/world-overview.js";
import { createWorldZone3d } from "./world/world-zone-3d.js";
import { planSections, sectionFocus, detailViewSpan, distanceToSection, STREAM_POLICY } from "./world/world-streaming.js";

export async function createWorldWorkspace(host) {
  const listeners = new AbortController(), listenerOptions = { signal: listeners.signal };
  const panel = document.querySelector("#world-workspace"); panel.hidden = false;
  const section = panel.querySelector("#world-section-select");
  const subregionSelect = panel.querySelector("#world-subregion-select");
  const cursorCoordsEl = panel.querySelector("#world-cursor-coords");
  const status = panel.querySelector("#world-load-status");
  const areaInput=panel.querySelector("#world-area"),search=panel.querySelector("#world-search"),streamInput=panel.querySelector("#world-streaming");
  let dataset = null, datasetError = null;
  try { dataset = await readWorldDataset(LOCAL_WORLD, host.catalog.version); }
  catch (error) { datasetError = error.message; status.textContent = datasetError; }
  const first = dataset?.index.sections.find(s => s.id === (dataset?.index?.default_section_id || LOCAL_WORLD.sectionId)) || dataset?.index.sections[0];
  const defaultArea = dataset?.index?.default_area || "all";
  const origin = [...host.getOrigin()];
  const root = new THREE.Group(); root.name = "Read-only World"; host.scene.add(root);
  const layer = createWorldLayer({renderer:host.renderer,root,getCamera:host.getCamera,originCm:origin,isBusy:host.busy,onStatus:()=>updateWorldStatus()});
  const zone3d = createWorldZone3d({
    scene: host.scene,
    renderer: host.renderer,
    getCamera: host.getCamera,
    controls: host.controls,
    originCm: origin,
    onStatus: (msg) => { if (status) status.textContent = msg; },
    onNotice: (msg) => host.notice?.(msg),
    onBuildHere: (ueCoords) => {
      navigation.focus_cm = [...ueCoords];
      host.setGroundPlaneZ?.(ueCoords[2]);
      host.notice?.(`Build spot set at X ${ueCoords[0]} Y ${ueCoords[1]} Z ${ueCoords[2]} — pick a piece on the left to build directly on the terrain!`);
    },
    onPlaceBuildHere: (ueCoords, opts = {}) => {
      host.placeBuildAtWorld?.(ueCoords, opts);
      updateBuildMarker();
    },
    onShow2dMap: () => {
      showMap({ restore: false }).catch((e) => host.notice?.(e.message));
    },
    onCameraMoved: () => {
      host.markRenderActive?.(1200);
    },
  });
  let overview=null,overviewState={},streamTimer=0,streamKey="",navigationSerial=0,detailActive=true,mapPointer=null;
  let navigation={mode:"overview",streaming_enabled:true,area_filter:defaultArea,focus_cm:[...origin],last_build_camera:null,overview_camera:null};
  let plannerDeferred=[];
  let locationChoices=null;
  areaInput.replaceChildren();
  const biomes = [...new Set((dataset?.index.sections||[]).map(r=>r.biome))];
  // Put Ashenfall first, then Modded Regions, then Dowdun Underground, then All Areas
  const sortedBiomes = biomes.sort((a, b) => {
    if (a === "Ashenfall") return -1;
    if (b === "Ashenfall") return 1;
    const am = a.startsWith("Mod:"), bm = b.startsWith("Mod:");
    if (am !== bm) return am ? -1 : 1;
    return a.localeCompare(b);
  });
  for (const area of sortedBiomes) areaInput.add(new Option(area, area));
  areaInput.add(new Option("All Realms", "all"));
  areaInput.value = sortedBiomes.includes(defaultArea) ? defaultArea : "all";
  section.replaceChildren();
  function populateLocations() {
    const current=section.value || requestedSection;
    section.replaceChildren();
    const areaRows = (dataset?.index.sections || []).filter((r) => navigation.area_filter === "all" || r.biome === navigation.area_filter);
    for(const row of locationChoices?.rows || areaRows) {
      if((navigation.area_filter==="all"||row.biome===navigation.area_filter)&&row.name.toLowerCase().includes(search.value.toLowerCase())) {
        section.add(new Option(row.name,row.id));
      }
    }
    if([...section.options].some(o=>o.value===current))section.value=current;
    panel.querySelector("#world-load-section").disabled=!section.options.length;

    if (subregionSelect) {
      const prevSub = subregionSelect.value;
      subregionSelect.replaceChildren(new Option("All Subregions", ""));
      const parentIds = new Set(areaRows.map((r) => r.parent_mod_id).filter(Boolean));
      for (const row of areaRows) {
        if (parentIds.has(row.id)) continue;
        subregionSelect.add(new Option(row.name, row.id));
      }
      if ([...subregionSelect.options].some((o) => o.value === prevSub)) subregionSelect.value = prevSub;
      const zoomBtn = panel.querySelector("#world-zoom-subregion");
      const enterBtn = panel.querySelector("#world-enter-subregion");
      if (zoomBtn) zoomBtn.disabled = !subregionSelect.value;
      if (enterBtn) enterBtn.disabled = !subregionSelect.value && !section.value;
    }
  }
  for (const row of dataset?.index.sections || []) section.add(new Option(row.name,row.id));
  section.value = first?.id || "";
  let requestedSection = section.value, worldEnabled = true, worldMismatch = false;
  let suspended = true, pendingWorld = null;
  const markChanged = options => host.markChanged(options);
  const cameraState=()=>({position_cm:worldPoint(host.getCamera().position,origin),target_cm:worldPoint(host.controls.target,origin),
    projection:host.getCamera().isOrthographicCamera?"orthographic":"perspective",size:host.getOrthoSize()});
  function restoreCamera(camera) {host.restoreView({camera,orientation:host.getOrientation()});}
  function updateWorldStatus() {
    const state=layer.getStatus(),issues=state.failed?.length || 0;
    const overviewIssues=overviewState.failed?.length || 0;
    status.dataset.error=String(issues>0||overviewIssues>0||!!state.error||!!datasetError||worldMismatch);
    if(!dataset||worldMismatch){status.textContent=worldMismatch?"Project world identity differs; context remains disabled":datasetError;return;}
    if(!worldEnabled){status.textContent="World unloaded";return;}
    const moddedRealmCount = (dataset.index.realms || []).filter((r) => r.isModded).length;
    const label=navigation.mode==="overview"?`World Map (${navigation.area_filter==="all"?"All Realms":navigation.area_filter})`:dataset.index.sections.find(s=>s.id===state.sectionId)?.name || "Nearby world";
    const summary=navigation.mode==="overview"?`${overviewState.loaded || 0}/${dataset.shared.overview.length} maps${moddedRealmCount?` • ${moddedRealmCount} modded realm${moddedRealmCount===1?"":"s"}`:""}`:
      `${state.loadedSectionIds.length} active region${state.loadedSectionIds.length===1?"":"s"}`;
    const pending=state.pending?.length || 0,deferred=(state.deferred?.length||0)+plannerDeferred.length;
    status.textContent=`${label} | ${summary}${pending?` | ${pending} loading`:""}${deferred?` | ${deferred} deferred`:""}${issues+overviewIssues?` | ${issues+overviewIssues} failed (Load / Retry)`:""}${!navigation.streaming_enabled?" | Streaming paused":""}`;
    overview?.setCoverage(layer.getTerrainIds());
  }
  async function prepareOverview() {
    if(overview)return overview;
    if(!dataset||worldMismatch)return null;
    overview=createWorldOverview({root:host.scene,dataset,resources:layer.resources,originCm:origin,getCamera:host.getCamera,isBusy:host.busy,
      onStatus:state=>{overviewState=state;updateWorldStatus();}});
    overview.setArea(navigation.area_filter);overview.setTerrainVisible(layer.getVisibility().terrain);overview.setVisible(worldEnabled);
    if (activeSaveClusters.length) overview.setSaveOverlayClusters?.(activeSaveClusters);
    if (paperThemeEnabled) overview.setPaperTheme?.(true);
    overview.load().catch(error=>host.notice(error.message));return overview;
  }
  // Clean floating 2D Map bar so entering the 3D World from the 2D Map is always one obvious click away!
  const mapEnterBar = document.createElement("div");
  mapEnterBar.className = "rsdw-map-enter-bar";
  mapEnterBar.hidden = true;
  mapEnterBar.innerHTML = `
    <span class="rsdw-map-enter-bar__label" id="world-map-enter-label">Ashenfall</span>
    <button type="button" id="world-floating-enter-3d" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Enter 3D World</button>
    <span class="rsdw-map-enter-bar__hint">or double-click anywhere on map</span>
  `;
  (document.querySelector("#builder-stage") || document.body).appendChild(mapEnterBar);
  const topoLegend = document.createElement("div");
  topoLegend.className = "rsdw-topo-legend";
  topoLegend.innerHTML = `<span><i class="rsdw-topo-legend__swatch"></i>CONTOUR: 4m / 20m INDEX</span><span>&bull;</span><span>GRID: 500m / 2km</span>`;
  (document.querySelector("#builder-stage") || document.body).appendChild(topoLegend);
  const mapEnterLabel = mapEnterBar.querySelector("#world-map-enter-label");
  const mapEnterBtn = mapEnterBar.querySelector("#world-floating-enter-3d");

  function syncEnter3dPrompt() {
    const activeId = selectedMapSubregionId || subregionSelect?.value || section.value || requestedSection || first?.id || "";
    const row = (dataset?.index.sections || []).find((s) => s.id === activeId);
    const labelName = row?.name || "Selected Zone";
    const enterBtn = panel.querySelector("#world-enter-subregion");
    if (enterBtn) {
      enterBtn.textContent = row ? `Enter 3D: ${row.name}` : "Enter 3D Zone";
      enterBtn.disabled = !activeId;
    }
    if (mapEnterLabel) mapEnterLabel.textContent = labelName;
    if (mapEnterBtn) {
      mapEnterBtn.textContent = row ? `Enter 3D World` : "Enter 3D Zone";
      mapEnterBtn.disabled = !activeId;
    }
    mapEnterBar.hidden = suspended || !worldEnabled || navigation.mode !== "overview" || zone3d.isActive();
  }

  mapEnterBtn?.addEventListener("click", () => {
    const targetId = selectedMapSubregionId || subregionSelect?.value || section.value || requestedSection || first?.id;
    if (targetId) enterLocation(targetId).catch((e) => host.notice(e.message));
  }, listenerOptions);

  function syncNavigation() {
    areaInput.value=navigation.area_filter;streamInput.checked=navigation.streaming_enabled;
    panel.querySelector("#world-map").setAttribute("aria-pressed",String(navigation.mode==="overview"));
    host.setMapMode?.(!suspended && worldEnabled && navigation.mode==="overview");
    overview?.setArea(navigation.area_filter);overview?.setVisible(worldEnabled);
    overview?.setMarkersVisible(navigation.mode==="overview"||!detailActive);
    populateLocations();updateWorldStatus();syncEnter3dPrompt();
  }
  async function stream(force=false) {
    if(!dataset||worldMismatch||!worldEnabled||suspended||host.busy())return;
    if(navigation.mode==="overview"||zone3d.isActive())return;
    const camera=host.getCamera(),span=detailViewSpan(camera,camera.position.distanceTo(host.controls.target));
    detailActive=span<(detailActive?1600:1200);overview?.setMarkersVisible(!detailActive);
    const focus=worldPoint(host.controls.target,origin);
    const dest=dataset.index.sections.find(s=>s.id===requestedSection);
    const destination=dest&&distanceToSection(focus,dest)===0?requestedSection:
      dataset.index.sections.find(s=>(navigation.area_filter==="all"||s.biome===navigation.area_filter)&&distanceToSection(focus,s)===0)?.id;
    const neighborhood=focus.map((v,i)=>i<2?Math.round(v/STREAM_POLICY.quantumCm)*STREAM_POLICY.quantumCm:v);
    const plan=planSections({sections:dataset.index.sections,focus:neighborhood,area:navigation.area_filter,destination,resident:layer.getStatus().loadedSectionIds});
    const desired=detailActive?(navigation.streaming_enabled?plan.desired:(destination?[destination]:[])):[];
    if(!navigation.streaming_enabled&&!force)return;
    const key=[...desired,detailActive,navigation.area_filter].join(":");if(!force&&key===streamKey)return;
    streamKey=key;plannerDeferred=plan.deferred;
    await layer.setSections({dataset,sectionIds:desired,sectionId:destination||desired[0],retry:force});updateWorldStatus();
  }
  function scheduleStream() {clearTimeout(streamTimer);streamTimer=setTimeout(()=>stream().catch(e=>host.notice(e.message)),STREAM_POLICY.debounceMs);}
  async function enterLocation(id,point=null) {
    if(host.busy()){pendingWorld=()=>enterLocation(id,point);host.notice("World change queued until editing finishes");return;}
    if(!dataset||worldMismatch)return;
    const row=dataset.index.sections.find(s=>s.id===id);if(!row)throw Error("Unknown world location");
    locationChoices=null;
    if(navigation.mode==="overview")navigation.overview_camera=cameraState();
    const token=++navigationSerial;requestedSection=id;section.value=id;worldEnabled=true;
    navigation.mode="build";navigation.focus_cm=point?[...point]:(overview?.navigationPoint(row)||sectionFocus(row,dataset.shared.overview));
    if(navigation.area_filter!=="all"&&navigation.area_filter!==row.biome)navigation.area_filter="all";
    detailActive=true;streamKey="";await prepareOverview();if(token!==navigationSerial)return;syncNavigation();
    // Hide the coarse continent overview tile & unload legacy coarse terrain so it NEVER z-fights with the real 3D Zone!
    overview?.setVisible(false);
    layer.unload();
    panel.querySelector(".world-location-menu").open=false;
    const loadedZone = await zone3d.loadZone(id, { centerCm: point || row.focus_cm, radiusCm: 12000 });
    if (token !== navigationSerial) return;
    if (loadedZone) {
      layer.unload();
      const groundZ = zone3d.sampleTerrainHeightAt(navigation.focus_cm[0], navigation.focus_cm[1]);
      if (Number.isFinite(groundZ)) navigation.focus_cm[2] = groundZ;
      const destinationCamera = cameraState();
      navigation.last_build_camera = destinationCamera;
      markChanged();
      return;
    }
    // Fallback to coarse overview tile if zone extraction is unavailable (e.g. modded realm without L_World)
    overview?.setVisible(true);
    const focus=uePoint(navigation.focus_cm,origin);
    host.frameDestination(new THREE.Box3().setFromCenterAndSize(focus,new THREE.Vector3(100,40,100)),focus);
    const destinationCamera=cameraState();navigation.last_build_camera=destinationCamera;markChanged();
    await stream(true);
    if(token===navigationSerial && JSON.stringify(cameraState())===JSON.stringify(destinationCamera) && layer.getStatus().loadedSectionIds.includes(id)) {
      const ray=new THREE.Ray(new THREE.Vector3(focus.x,100000,focus.z),new THREE.Vector3(0,-1,0));const hit=layer.raycastSurface(ray);
      if(hit&&Math.abs(hit.point.y-focus.y)<200){const delta=(hit.point.y-focus.y)*100;destinationCamera.target_cm[2]+=delta;destinationCamera.position_cm[2]+=delta;restoreCamera(destinationCamera);navigation.last_build_camera=destinationCamera;markChanged();}
    }
  }
  async function showMap({restore=true}={}) {
    if(host.busy()){pendingWorld=()=>showMap({restore});host.notice("World change queued until editing finishes");return;}
    zone3d.hideZone();
    const token=++navigationSerial;if(navigation.mode==="build")navigation.last_build_camera=cameraState();
    navigation.mode="overview";worldEnabled=true;clearTimeout(streamTimer);streamKey="";
    await prepareOverview();if(token!==navigationSerial)return;syncNavigation();
    if(restore&&navigation.overview_camera)restoreCamera(navigation.overview_camera);
    else {const box=overview?.getBounds();if(box)host.frameMap(box);}
    navigation.overview_camera=cameraState();markChanged();
    if(dataset)await layer.setSections({dataset,sectionIds:[]});
  }
  async function returnToBuild() {
    if(host.busy()){pendingWorld=returnToBuild;return;}
    if(navigation.mode==="overview")navigation.overview_camera=cameraState();
    navigation.mode="build";worldEnabled=true;const token=++navigationSerial;detailActive=true;streamKey="";await prepareOverview();if(token!==navigationSerial)return;syncNavigation();
    if(navigation.last_build_camera)restoreCamera(navigation.last_build_camera);
    else if(host.count())host.frameBuild();
    else return enterLocation(requestedSection||first?.id);
    markChanged();await stream(true);
  }
  async function runWorld(action) {
    if (host.busy()) { pendingWorld = action; status.textContent = "World change queued until editing finishes"; return; }
    pendingWorld = null;
    if (action === "unload") { navigationSerial++;clearTimeout(streamTimer);streamKey="";worldEnabled=false;layer.unload();overview?.setVisible(false);markChanged();return; }
    const token=++navigationSerial;worldEnabled=true; markChanged();
    if (!dataset || worldMismatch) { status.textContent=worldMismatch?"Project world identity differs; context remains disabled":datasetError; return; }
    try {await prepareOverview();if(token!==navigationSerial||!worldEnabled)return;syncNavigation();overview?.load({retry:true});
      if(action==="load") {requestedSection=section.value||requestedSection;navigation.mode="build";syncNavigation();
        // Explicit Load keeps the saved camera; Build Here is the navigation action.
        await layer.loadSection({dataset,sectionId:requestedSection});}
      else if(navigation.mode==="overview")await showMap();else await stream(true);
    }
    catch(error) { status.textContent=error.message; }
  }
  function frame() {
    if(navigation.mode==="overview"){const b=overview?.getBounds();if(b)host.frameMap(b);markChanged();return;}
    const box=layer.getBounds(),focus=layer.getFocus();
    if (!box || !focus) return;
    host.frameWorld(box,focus); markChanged();
  }
  function action(id,callback) {panel.querySelector(id).addEventListener("click",()=>Promise.resolve().then(callback).catch(error=>host.notice(error.message)), listenerOptions);}
  const menus=[...panel.querySelectorAll("details")];
  function positionMenus() {
    const hostRect = (panel.closest(".workspace") || panel).getBoundingClientRect();
    for (const menu of menus) {
      if (!menu.open) continue;
      const actions = menu.querySelector(".project-menu-actions");
      if (!actions) continue;
      actions.style.left = "0px";
      actions.style.right = "auto";
      const r = menu.getBoundingClientRect();
      const width = Math.max(184, actions.getBoundingClientRect().width || 184);
      const maxLeft = Math.max(hostRect.left + 8, hostRect.right - width - 8);
      const clampedLeft = Math.max(hostRect.left + 8, Math.min(r.left, maxLeft));
      actions.style.left = `${clampedLeft - r.left}px`;
      actions.style.right = "auto";
    }
  }
  for(const menu of menus)menu.addEventListener("toggle",positionMenus);window.addEventListener("resize",positionMenus);
  let selectedMapSubregionId = "";
  async function zoomToSubregion(id) {
    if (!dataset || worldMismatch) return;
    if (navigation.mode !== "overview") await showMap({ restore: false });
    if (!id) {
      selectedMapSubregionId = "";
      overview?.setSelectedSection("");
      const box = overview?.getBounds();
      if (box) host.frameMap(box);
      return;
    }
    const row = dataset.index.sections.find((s) => s.id === id);
    if (!row) return;
    selectedMapSubregionId = id;
    requestedSection = id;
    section.value = id;
    if (subregionSelect && [...subregionSelect.options].some((o) => o.value === id)) {
      subregionSelect.value = id;
    }
    const zoomBtn = panel.querySelector("#world-zoom-subregion");
    const enterBtn = panel.querySelector("#world-enter-subregion");
    if (zoomBtn) zoomBtn.disabled = false;
    if (enterBtn) enterBtn.disabled = false;
    overview?.setSelectedSection(id);
    syncEnter3dPrompt();
    const subBox = overview?.getSectionBounds?.(id);
    if (subBox) {
      host.frameMap(subBox);
      navigation.overview_camera = cameraState();
      markChanged({ cameraOnly: true });
    }
    host.notice(`Focused ${row.name} — click "Enter 3D World" or double-click the map to enter 3D`);
  }

  action("#world-load-section",()=>enterLocation(section.value,locationChoices?.point)); action("#world-unload-section",()=>runWorld("unload"));
  action("#world-resume",()=>runWorld("resume"));action("#world-map",()=>showMap());action("#world-return-build",returnToBuild);
  action("#world-zoom-subregion",()=>zoomToSubregion(subregionSelect?.value || ""));
  action("#world-enter-subregion",()=>enterLocation(subregionSelect?.value || section.value || requestedSection));
  subregionSelect?.addEventListener("change", () => {
    const val = subregionSelect.value;
    zoomToSubregion(val).catch((e) => host.notice(e.message));
  }, listenerOptions);
  search.addEventListener("input",()=>{locationChoices=null;populateLocations();}, listenerOptions);
  areaInput.addEventListener("change",()=>{
    const value=areaInput.value;
    const apply=async()=>{locationChoices=null;navigation.area_filter=value;navigation.overview_camera=null;populateLocations();await showMap({restore:false});};
    if(host.busy())pendingWorld=apply;else apply().catch(e=>host.notice(e.message));
  }, listenerOptions);
  streamInput.addEventListener("change",()=>{
    const enabled=streamInput.checked;
    const apply=async()=>{navigation.streaming_enabled=enabled;streamKey="";markChanged();updateWorldStatus();
      if(enabled)await stream(true);
      else if(dataset){const state=layer.getStatus();await layer.setSections({dataset,sectionIds:state.loadedSectionIds,sectionId:state.loadedSectionId});}
    };
    if(host.busy())pendingWorld=apply;else apply().catch(e=>host.notice(e.message));
  }, listenerOptions);
  action("#world-frame-section",frame);
  const layerInputs=[...panel.querySelectorAll("[data-world-layer]")];
  function syncLayerControls(){for(const input of layerInputs)input.checked=layer.getVisibility()[input.dataset.worldLayer];}
  for(const input of layerInputs)input.addEventListener("change",()=>{layer.setLayerVisible(input.dataset.worldLayer,input.checked);
    if(input.dataset.worldLayer==="terrain")overview?.setTerrainVisible(input.checked);markChanged();}, listenerOptions);
  syncLayerControls();
  function cameraChanged(){if(!suspended)scheduleStream();}
  host.controls.addEventListener("change",cameraChanged);
  const canvas=host.renderer.domElement;
  function mapDown(event){if(suspended||!worldEnabled||navigation.mode!=="overview"||event.button!==0||host.busy())return;
    mapPointer={id:event.pointerId,x:event.clientX,y:event.clientY};event.stopImmediatePropagation();canvas.setPointerCapture(event.pointerId);}
  function mapUp(event){if(!mapPointer||mapPointer.id!==event.pointerId)return;
    const clicked=Math.hypot(event.clientX-mapPointer.x,event.clientY-mapPointer.y)<5;mapPointer=null;event.stopImmediatePropagation();canvas.releasePointerCapture(event.pointerId);
    if(!clicked)return;const hit=overview?.hit(event,canvas);
    if(hit?.saveCluster){
      window.dispatchEvent(new CustomEvent("rsdw:save-cluster-click", { detail: hit.saveCluster }));
      return;
    }
    if(hit?.build){returnToBuild().catch(e=>host.notice(e.message));return;}
    if(!hit?.section)return;
    // Clicking a subregion label/marker zooms into it first; clicking again (or clicking zoomed-in terrain) enters Advanced Placement!
    const camDist = host.getCamera().position.distanceTo(host.controls.target);
    if (hit.fromLabel && selectedMapSubregionId !== hit.section.id) {
      zoomToSubregion(hit.section.id).catch(e=>host.notice(e.message));
      return;
    }
    if (hit.fromTerrain && camDist > 2600 && selectedMapSubregionId !== hit.section.id) {
      zoomToSubregion(hit.section.id).catch(e=>host.notice(e.message));
      return;
    }
    enterLocation(hit.section.id, hit.point).catch(e=>host.notice(e.message));
  }
  function mapCancel(){mapPointer=null;}
  let hoverRaf = 0;
  let lastHoverRun = 0;
  let pendingHoverEvent = null;
  function runMapHover() {
    hoverRaf = 0;
    const event = pendingHoverEvent;
    pendingHoverEvent = null;
    if (!event || suspended || !worldEnabled || navigation.mode !== "overview" || event.buttons) return;
    lastHoverRun = performance.now();
    const h = overview?.hit(event, canvas, { terrain: true });
    canvas.title = h?.name ? `${h.name} (Click to zoom / Build Here)` : "World Map";
    if (cursorCoordsEl) {
      if (h?.point) {
        cursorCoordsEl.textContent = `${h.name || "Map"} • X ${Math.round(h.point[0]).toLocaleString()} Y ${Math.round(h.point[1]).toLocaleString()} Z ${Math.round(h.point[2]).toLocaleString()} cm`;
      } else {
        cursorCoordsEl.textContent = "";
      }
    }
  }
  function mapHover(event){
    if(!suspended&&worldEnabled&&navigation.mode==="overview"&&!event.buttons){
      pendingHoverEvent = { clientX: event.clientX, clientY: event.clientY, buttons: event.buttons };
      if (!hoverRaf && performance.now() - lastHoverRun >= 36) {
        hoverRaf = requestAnimationFrame(runMapHover);
      }
    } else {
      pendingHoverEvent = null;
      if (hoverRaf) { cancelAnimationFrame(hoverRaf); hoverRaf = 0; }
      canvas.title="";
      if (cursorCoordsEl && navigation.mode !== "overview") cursorCoordsEl.textContent = "";
    }
  }
  function mapDblClick(event) {
    if (suspended || !worldEnabled || navigation.mode !== "overview" || host.busy()) return;
    const hit = overview?.hit(event, canvas, { terrain: true });
    if (hit?.section) {
      event.preventDefault();
      event.stopImmediatePropagation();
      enterLocation(hit.section.id, hit.point || null).catch((e) => host.notice(e.message));
    } else if (selectedMapSubregionId || section.value) {
      enterLocation(selectedMapSubregionId || section.value, hit?.point || null).catch((e) => host.notice(e.message));
    }
  }
  canvas.addEventListener("pointerdown",mapDown,true);canvas.addEventListener("pointerup",mapUp,true);
  canvas.addEventListener("pointercancel",mapCancel);canvas.addEventListener("pointermove",mapHover);
  canvas.addEventListener("dblclick",mapDblClick,true);
  const gestureTimer=setInterval(()=>{if(suspended)return;if(pendingWorld&&!host.busy()){const action=pendingWorld;pendingWorld=null;
    Promise.resolve(typeof action==="function"?action():runWorld(action)).catch(e=>host.notice(e.message));}else if(!host.busy()&&worldEnabled)scheduleStream();},500);
  function captureContext() {
    return {requested_section_id:requestedSection,world_enabled:worldEnabled,visible_world_layers:layer.getVisibility(),
      navigation:{...structuredClone(navigation),focus_cm:worldPoint(host.controls.target,origin)},camera:cameraState()};
  }
  async function deactivate() {
    suspended=true;navigationSerial++;pendingWorld=null;clearTimeout(streamTimer);streamKey="";
    mapEnterBar.hidden = true;
    zone3d.hideZone();
    layer.unload();root.visible=false;host.setMapMode(false);
    if(overview){const old=overview;overview=null;await old.dispose();}overviewState={};
  }
  async function start(context=null) {
    root.visible=true;suspended=false;
    worldMismatch = !LOCAL_WORLD.dynamicVersion && !!dataset && !!host.getWorldIdentity() && host.getWorldIdentity() !== dataset.index.scene_sha256;
    if(context){
      requestedSection=context.requested_section_id;section.value=requestedSection;worldEnabled=context.world_enabled;
      navigation=projectNavigation(context);restoreCamera(context.camera);
      for(const [name,visible]of Object.entries(context.visible_world_layers))layer.setLayerVisible(name,visible);
      syncLayerControls();
      if(navigation.area_filter==="all"&&defaultArea&&defaultArea!=="all")navigation.area_filter=defaultArea;
      if(navigation.area_filter!=="all"&&!dataset?.index.sections.some(s=>s.biome===navigation.area_filter))navigation.area_filter=defaultArea;
      if(dataset&&!dataset.index.sections.some(s=>s.id===requestedSection))requestedSection=planSections({sections:dataset.index.sections,focus:navigation.focus_cm}).desired[0]||"";
      syncNavigation();
      if(worldEnabled&&!worldMismatch){await prepareOverview();syncNavigation();if(navigation.mode==="build")await stream(true);}
    }else await showMap({restore:false});
    updateBuildMarker();updateWorldStatus();
  }
  let activeSaveClusters = [];
  let paperThemeEnabled = document.documentElement.dataset.theme === "architect";
  function setSaveOverlayClusters(clusters) {
    activeSaveClusters = Array.isArray(clusters) ? clusters : [];
    overview?.setSaveOverlayClusters?.(activeSaveClusters);
  }
  function setPaperTheme(enabled) {
    paperThemeEnabled = Boolean(enabled);
    overview?.setPaperTheme?.(paperThemeEnabled);
  }
  function updateBuildMarker(){const bounds=host.getBuildBounds?.();overview?.setBuildPoint(bounds?worldPoint(bounds.getCenter(new THREE.Vector3()),origin):null);}
  return {start,deactivate,captureContext,updateBuildMarker,setSaveOverlayClusters,setPaperTheme,layer,zone3d,runWorld,frame,enterLocation,showMap,returnToBuild,stream,
    identity:()=>dataset?.index.scene_sha256 || null,
    error:()=>datasetError || (worldMismatch?"Project world identity differs; context remains disabled":null),
    isMap:()=>!suspended&&worldEnabled&&navigation.mode==="overview",getNavigation:()=>structuredClone(navigation),getOverviewMetrics:()=>overview?.getMetrics(),
    beforeFrameBuild(){if(!suspended&&navigation.mode==="overview"){navigation.overview_camera=cameraState();navigation.mode="build";syncNavigation();streamKey="";}},
    render:scene=>layer.render(scene),
    surface:ray=>{
      if (suspended || !worldEnabled) return null;
      if (zone3d.isActive()) {
        const zh = zone3d.raycastGround(ray);
        if (zh) return zh;
      }
      return layer.raycastSurface(ray);
    },
    clipDistance:()=>Math.max(layer.getBounds()?.getSize(new THREE.Vector3()).length()||0,overview?.getBounds()?.getSize(new THREE.Vector3()).length()||0),
    async dispose(){listeners.abort();if(hoverRaf){cancelAnimationFrame(hoverRaf);hoverRaf=0;}await deactivate();mapEnterBar.remove();zone3d.dispose();clearInterval(gestureTimer);host.controls.removeEventListener("change",cameraChanged);
      canvas.removeEventListener("pointerdown",mapDown,true);canvas.removeEventListener("pointerup",mapUp,true);canvas.removeEventListener("pointercancel",mapCancel);canvas.removeEventListener("pointermove",mapHover);canvas.removeEventListener("dblclick",mapDblClick,true);
      for(const menu of menus)menu.removeEventListener("toggle",positionMenus);window.removeEventListener("resize",positionMenus);
      layer.unload();if(overview)await overview.dispose();await layer.dispose();root.removeFromParent();},
  };
}
