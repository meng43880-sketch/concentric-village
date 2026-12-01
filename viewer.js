import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const byId = id => document.getElementById(id);
const viewer = byId('viewer');
const viewport = byId('viewport');
const settings = [...document.querySelectorAll('[data-view],[data-zoom]')];
const camera = new THREE.PerspectiveCamera(42, 1, 2, 1800);
const stage = new THREE.Scene();
stage.background = new THREE.Color('#758179');
const hemi = new THREE.HemisphereLight(0xf4f7fb, 0x8c958c, 2.25);
const sunlight = new THREE.DirectionalLight(0xffffff, 2.0);
sunlight.position.set(-90,130,65);
stage.add(hemi,sunlight);
const views = {
  overview: { target:[0,0,0], direction:[.24,.88,1], span:140 },
  plaza: { target:[0,0,0], direction:[.22,.82,1], span:55 },
  plan: { target:[0,0,0], direction:[0,1,.0005], span:135 },
};
let renderer, controls, loaded = false, active = 'overview';
let modelInstances = 0;
let treeInstances = 0;
const treeBatches = [];
const treeFrustum = new THREE.Frustum();
const projection = new THREE.Matrix4();
const treeSphere = new THREE.Sphere();
const transform = new THREE.Matrix4();

function tuneMaps(material) {
  const sharpness = Math.min(8,renderer.capabilities.getMaxAnisotropy());
  for (const map of [material.map,material.normalMap,material.roughnessMap,material.metalnessMap,material.aoMap]) {
    if (map) map.anisotropy = sharpness;
  }
  if (material.alphaTest>0 && !material.userData.hardAlphaMask) material.alphaToCoverage = true;
}

function treeDetail(asset, matrices) {
  const entries = matrices.map(matrix => {
    const center = new THREE.Vector3(0,.5,0).applyMatrix4(matrix);
    const size = new THREE.Vector3().setFromMatrixScale(matrix);
    return { matrix, center, height:size.y, radius:size.length()*.5 };
  });
  const levels = ['near','mid','far'].map((name,i) => {
    const node = asset.getObjectByName(asset.name+'_'+name);
    if (!node) throw new Error('Missing tree detail '+asset.name+' '+name);
    const capacity = Math.min(entries.length,[48,410,entries.length][i]);
    const parts = [];
    node.traverse(mesh => {
      if (!mesh.isMesh) return;
      const material = mesh.material;
      if (!material.map) throw new Error('Missing texture on '+asset.name+' '+name);
      tuneMaps(material);
      const batch = new THREE.InstancedMesh(mesh.geometry,material,capacity);
      batch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      batch.frustumCulled=false;
      batch.visible=false;
      stage.add(batch);
      parts.push({batch,source:mesh.matrixWorld});
    });
    return {capacity,parts};
  });
  treeBatches.push({ entries, levels, farPixels:asset.userData.far_lod_pixels ?? 20 });
}

function setTreeDetail() {
  camera.updateMatrixWorld();
  projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
  treeFrustum.setFromProjectionMatrix(projection);
  const pixelsAtOneUnit=viewport.clientHeight/(2*Math.tan(THREE.MathUtils.degToRad(camera.fov*.5)));
  for (const group of treeBatches) {
    const [near,mid,far]=[[],[],[]];
    for (const tree of group.entries) {
      treeSphere.set(tree.center,tree.radius);
      if (!treeFrustum.intersectsSphere(treeSphere)) continue;
      const size=tree.height*pixelsAtOneUnit/Math.max(1,tree.center.distanceTo(camera.position));
      if (size>66) near.push({tree,size});
      else if (size>group.farPixels) mid.push({tree,size});
      else far.push(tree);
    }
    near.sort((a,b)=>b.size-a.size);
    mid.unshift(...near.splice(group.levels[0].capacity));
    mid.sort((a,b)=>b.size-a.size);
    for (const item of mid.splice(group.levels[1].capacity)) far.push(item.tree);
    const visible = [near.map(item=>item.tree),mid.map(item=>item.tree),far];
    for (const [i,level] of group.levels.entries()) {
      for (const {batch,source} of level.parts) {
        const trees=visible[i];
        batch.count=trees.length;
        batch.visible=trees.length>0;
        if (!batch.visible) continue;
        trees.forEach(({matrix},index)=>batch.setMatrixAt(index,transform.multiplyMatrices(matrix,source)));
        batch.instanceMatrix.needsUpdate=true;
      }
    }
  }
}

function draw() {
  if (!loaded) return;
  const near = Math.max(.35,camera.position.distanceTo(controls.target)/90);
  if (Math.abs(camera.near-near)>.03) {
    camera.near=near;
    camera.updateProjectionMatrix();
  }
  setTreeDetail();
  renderer.render(stage,camera);
}
function resize() {
  const {width,height} = viewport.getBoundingClientRect();
  if (!(width && height)) return;
  renderer.setSize(width,height,false);
  camera.aspect = width/height;
  camera.updateProjectionMatrix();
  draw();
}
function reset(view) {
  active = view;
  const {target,direction,span} = views[view];
  const angle = Math.atan(Math.min(1,camera.aspect)*Math.tan(THREE.MathUtils.degToRad(camera.fov*.5)));
  const distance = span/Math.sin(angle);
  controls.maxDistance = Math.max(1050,distance*2.2);
  controls.target.fromArray(target);
  camera.position.fromArray(direction).normalize().multiplyScalar(distance).add(controls.target);
  controls.update();
  for (const button of document.querySelectorAll('[data-view]'))
    button.setAttribute('aria-pressed',String(button.dataset.view===active));
  draw();
}
function mountAssets(gltf, data) {
  gltf.scene.updateMatrixWorld(true);
  const terrain = gltf.scene.getObjectByName('terrain');
  if (!terrain) throw new Error('Missing landscape');
  terrain.traverse(part => { if (part.isMesh) tuneMaps(part.material); });
  stage.add(terrain);
  const basis = new THREE.Matrix4().makeRotationX(-Math.PI/2);
  const inverse = basis.clone().invert();
  for (const [id, placements] of Object.entries(data.assets)) {
    const asset = gltf.scene.getObjectByName(id);
    if (!asset) throw new Error('Missing asset '+id);
    const matrices = placements.map(transform => basis.clone().multiply(new THREE.Matrix4().fromArray(transform)).multiply(inverse));
    modelInstances += matrices.length;
    if (data.treeIds.includes(id)) {
      treeDetail(asset,matrices);
      treeInstances += matrices.length;
      continue;
    }
    asset.traverse(part => {
      if (!part.isMesh) return;
      tuneMaps(part.material);
      if (part.material.name?.startsWith('Roof')) {
        part.material.polygonOffset = true;
        part.material.polygonOffsetFactor = -1;
        part.material.polygonOffsetUnits = -1;
      }
      const batch = new THREE.InstancedMesh(part.geometry, part.material, matrices.length);
      matrices.forEach((matrix,i)=>batch.setMatrixAt(i,matrix.clone().multiply(part.matrixWorld)));
      batch.instanceMatrix.needsUpdate = true;
      batch.computeBoundingSphere();
      stage.add(batch);
    });
  }
}

async function load() {
  renderer = new THREE.WebGLRenderer({antialias:true, powerPreference:'high-performance'});
  renderer.setPixelRatio(Math.min(devicePixelRatio,1.55));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = .91;
  viewport.appendChild(renderer.domElement);
  renderer.domElement.setAttribute('aria-label','3D‑вид деревни');
  controls = new OrbitControls(camera,renderer.domElement);
  controls.minDistance = 16;
  controls.minPolarAngle = .00001;
  controls.maxPolarAngle = Math.PI*.475;
  controls.listenToKeyEvents(renderer.domElement);
  renderer.domElement.tabIndex = 0;
  controls.addEventListener('change',draw);
  renderer.domElement.addEventListener('webglcontextlost',e=>{
    e.preventDefault();
    fail('3D‑контекст остановился. Перезагрузите модель.');
  });
  resize();
  new ResizeObserver(resize).observe(viewport);
  reset('overview');
  const gltfLoader = new GLTFLoader();
  const [gltf,map] = await Promise.all([
    gltfLoader.loadAsync('./village-plain.glb?v=fir-linden-39e5251e54a5', event=>{
      if (event.lengthComputable) byId('progress').value=event.loaded/event.total;
    }),
    fetch('./placements-plain.json?v=fir-linden-39e5251e54a5').then(r=>{if(!r.ok) throw new Error('Placements unavailable'); return r.json();}),
  ]);
  mountAssets(gltf,map);
  loaded=true;
  viewer.dataset.instances=String(modelInstances);
  viewer.dataset.trees=String(treeInstances);
  viewer.dataset.ready='true';
  byId('load').hidden=true;
  for(const button of settings) button.disabled=false;
  draw();
}
function fail(message) {
  loaded=false;
  byId('load').hidden=false;
  byId('load-title').textContent=message;
  byId('progress').hidden=true;
  byId('retry').hidden=false;
}

settings.forEach(button=>button.addEventListener('click',()=>{
  if(button.dataset.view) reset(button.dataset.view);
  else {
    const delta=camera.position.clone().sub(controls.target);
    delta.setLength(THREE.MathUtils.clamp(delta.length()*Number(button.dataset.zoom),controls.minDistance,controls.maxDistance));
    camera.position.copy(controls.target).add(delta);
    controls.update();
    draw();
  }
}));
byId('retry').addEventListener('click',()=>location.reload());
if (viewer.requestFullscreen && document.fullscreenEnabled) {
  const button=byId('fullscreen');
  button.hidden=false;
  button.addEventListener('click',async ()=>{
    try { await (document.fullscreenElement ? document.exitFullscreen() : viewer.requestFullscreen()); } catch {}
  });
}
load().catch(error=>{
  console.error(error);
  fail(renderer ? 'Не удалось загрузить 3D‑модель.' : 'Для просмотра нужен браузер с WebGL 2.');
});
