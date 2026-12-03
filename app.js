if('serviceWorker' in navigator){navigator.serviceWorker.register('./sw.js').catch(()=>{});}
function forceReload(){if('caches' in window){caches.keys().then(k=>Promise.all(k.map(c=>caches.delete(c)))).then(()=>window.location.reload(true));}else{window.location.reload(true);}}

const Z = window.Z || [];
let isTruck = localStorage.getItem('sp_truck') === '1';
let gpsStarted = false, autoMode = true, isTracking = false;
let activeZone = null, endLat = null, endLon = null, currentLimit = null, zoneTotalKm = 0;
let timerId = null, startTime = 0, distanceKm = 0, lastCoords = null, prevNavCoords = null;
let isMovingByIMU = true, lastMotionTime = Date.now(), simStep = 0, simTimer = null;

const MAX_SPEED = 160;
function speedToAngle(spd){
    const c = Math.max(0, Math.min(MAX_SPEED, spd));
    return -125 + (c / MAX_SPEED) * 250;
}

function polarToXY(cx, cy, r, angleDeg){
    const rad = (angleDeg - 90) * Math.PI / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function makeArcPath(spdFrom, spdTo, radius){
    const r = radius || 95;
    if(spdTo <= spdFrom) return '';
    const a1 = speedToAngle(spdFrom), a2 = speedToAngle(spdTo);
    const p1 = polarToXY(125, 125, r, a1), p2 = polarToXY(125, 125, r, a2);
    const large = (a2 - a1) > 180 ? 1 : 0;
    return `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
}

(function buildTicks(){
    const g = document.getElementById('gaugeTicks');
    if(!g) return;
    let html = '';
    for(let s = 0; s <= MAX_SPEED; s += 10){
        const ang = speedToAngle(s), isMaj = s % 20 === 0;
        const p1 = polarToXY(125, 125, isMaj ? 82 : 86, ang);
        const p2 = polarToXY(125, 125, 95, ang);
        html += `<line x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}" stroke="${isMaj?'#fff':'#666'}" stroke-width="${isMaj?2.5:1.5}"/>`;
        if(isMaj){
            const pt = polarToXY(125, 125, 67, ang);
            html += `<text x="${pt.x.toFixed(1)}" y="${pt.y.toFixed(1)}" fill="#ccc" font-size="11" font-weight="700" text-anchor="middle" dominant-baseline="central">${s}</text>`;
        }
    }
    g.innerHTML = html;
})();

function updateGauge(avg, lim, targetReduceSpd){
    const isOver = lim && avg > lim + 8;
    const needleColor = isOver ? '#ff3b30' : '#30d158';

    const needle = document.getElementById('needle');
    if(needle) needle.setAttribute('transform', `rotate(${speedToAngle(avg).toFixed(1)} 125 125)`);

    const poly = document.getElementById('needlePoly');
    const hub = document.getElementById('needleHub');
    if(poly) poly.setAttribute('fill', needleColor);
    if(hub) hub.setAttribute('stroke', needleColor);

    const dangerArc = document.getElementById('dangerArc');
    if(dangerArc){
        dangerArc.setAttribute('d', (lim && lim + 9 < MAX_SPEED) ? makeArcPath(lim + 9, MAX_SPEED, 95) : '');
    }

    const reduceGroup = document.getElementById('reduceGroup');
    const reduceArc = document.getElementById('reduceArc');
    const reduceHead = document.getElementById('reduceHead');
    const recHint = document.getElementById('recHint');

    if(reduceGroup && reduceArc && reduceHead && recHint){
        if(isOver && targetReduceSpd !== null && targetReduceSpd < avg){
            const rArc = 109;
            const fromSpd = Math.max(0, targetReduceSpd);
            const toSpd = Math.min(MAX_SPEED, avg);
            reduceArc.setAttribute('d', makeArcPath(fromSpd, toSpd, rArc));

            const tipAng = speedToAngle(fromSpd);
            const tip = polarToXY(125, 125, rArc, tipAng);
            const backInner = polarToXY(125, 125, rArc - 6, tipAng + 6);
            const backOuter = polarToXY(125, 125, rArc + 6, tipAng + 6);
            reduceHead.setAttribute('points', `${tip.x.toFixed(1)},${tip.y.toFixed(1)} ${backInner.x.toFixed(1)},${backInner.y.toFixed(1)} ${backOuter.x.toFixed(1)},${backOuter.y.toFixed(1)}`);

            reduceGroup.style.display = 'inline';
            recHint.innerText = 'Снизить до ' + fromSpd;
        } else {
            reduceGroup.style.display = 'none';
            recHint.innerText = '';
        }
    }
}

const CAR_SVG = `<svg class="veh-svg" viewBox="0 0 64 26"><path d="M5,17 L8,11 L19,10 L27,4 L45,4 L53,10 L60,12 L61,17 L57,17 A5,5 0 0,1 47,17 L21,17 A5,5 0 0,1 11,17 Z"/><circle cx="16" cy="18" r="4"/><circle cx="52" cy="18" r="4"/></svg>`;
const TRUCK_SVG = `<svg class="veh-svg" viewBox="0 0 64 26"><path d="M2,3 L42,3 L42,17 L2,17 Z M44,6 L55,6 L60,12 L61,17 L44,17 Z"/><circle cx="10" cy="19" r="3.5"/><circle cx="19" cy="19" r="3.5"/><circle cx="36" cy="19" r="3.5"/><circle cx="54" cy="19" r="3.5"/></svg>`;

function updateVehBtn(){
    document.getElementById('vehBtn').innerHTML = isTruck
        ? TRUCK_SVG + '<span class="veh-txt">ГРУЗОВАЯ</span>'
        : CAR_SVG + '<span class="veh-txt">ЛЕГКОВАЯ</span>';
}
updateVehBtn();

function renderLimitSign(lim){
    const s = document.getElementById('limitSign');
    if(lim){s.innerText = lim; s.classList.remove('empty');}
    else{s.innerText = '—'; s.classList.add('empty');}
    updateGauge(Number(document.getElementById('avgSpeed').innerText) || 0, lim, null);
}

function toggleVehicle(){
    isTruck = !isTruck;
    localStorage.setItem('sp_truck', isTruck ? '1' : '0');
    updateVehBtn();
    if(activeZone){
        currentLimit = isTruck ? activeZone.at(7) : activeZone.at(6);
        renderLimitSign(currentLimit);
        updateUI();
    }
}

function initIMU(){
    if(typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function'){
        DeviceMotionEvent.requestPermission().then(r=>{if(r==='granted')window.addEventListener('devicemotion',onMotion);}).catch(()=>{});
    }else{window.addEventListener('devicemotion',onMotion);}
}

function onMotion(e){
    const a = e.acceleration;
    if(!a || a.x === null) return;
    if(Math.sqrt(a.x*a.x + a.y*a.y + a.z*a.z) > 0.35){isMovingByIMU = true; lastMotionTime = Date.now();}
    else if(Date.now() - lastMotionTime > 2000){isMovingByIMU = false;}
}

function distKm(a,b,c,d){
    const R=6371, dL=(c-a)*Math.PI/180, dN=(d-b)*Math.PI/180;
    const x=Math.sin(dL/2)**2 + Math.cos(a*Math.PI/180)*Math.cos(c*Math.PI/180)*Math.sin(dN/2)**2;
    return R*2*Math.atan2(Math.sqrt(x),Math.sqrt(1-x));
}

function getBearing(a,b,c,d){
    const f1=a*Math.PI/180, f2=c*Math.PI/180, dL=(d-b)*Math.PI/180;
    const y=Math.sin(dL)*Math.cos(f2), x=Math.cos(f1)*Math.sin(f2)-Math.sin(f1)*Math.cos(f2)*Math.cos(dL);
    return (Math.atan2(y,x)*180/Math.PI+360)%360;
}

function angleDiff(a,b){const d=Math.abs(a-b)%360; return d>180 ? 360-d : d;}

function startGPS(){
    if(gpsStarted) return;
    if(!navigator.geolocation){document.getElementById('status').innerText='GPS не поддерживается'; return;}
    gpsStarted = true; initIMU();
    document.getElementById('status').innerText = 'Запрос GPS...';
    try{if('wakeLock' in navigator)navigator.wakeLock.request('screen');}catch(e){}
    navigator.geolocation.watchPosition(onPos, e=>{
        gpsStarted = false;
        document.getElementById('status').innerText = 'Ошибка GPS ('+e.code+')';
    }, {enableHighAccuracy:true, maximumAge:0, timeout:10000});
}

function resetMetrics(){
    distanceKm=0; lastCoords=null; currentLimit=null; activeZone=null; zoneTotalKm=0;
    renderLimitSign(null);
    const el = document.getElementById('avgSpeed');
    el.innerText = '0'; el.classList.remove('over');
    updateGauge(0, null, null);
    document.getElementById('distance').innerText = '0.00 км';
    document.getElementById('time').innerText = '00:00';
}

function handleAutoBtn(){
    if(!gpsStarted){
        startGPS(); autoMode=true; updateAutoBtn(); resetMetrics();
        document.getElementById('zoneInfo').innerText = 'Ожидание камеры или нажатия СТАРТ';
        return;
    }
    autoMode = !autoMode; updateAutoBtn();
    if(!isTracking){
        resetMetrics();
        document.getElementById('zoneInfo').innerText = autoMode ? 'Ожидание камеры или нажатия СТАРТ' : 'Только ручной режим';
    }
}

function updateAutoBtn(){
    const b = document.getElementById('autoBtn');
    if(autoMode){b.innerText='АВТОПОИСК КАМЕР: ВКЛ ('+Z.length+')'; b.className='btn-auto active';}
    else{b.innerText='АВТОПОИСК КАМЕР: ВЫКЛ'; b.className='btn-auto off';}
}

function manualToggle(){
    if(!gpsStarted){startGPS(); updateAutoBtn();}
    isTracking ? stopTracking('Остановлено вручную') : startTracking(null,null,null,0);
}

function startTracking(r,fLat,fLon,totKm){
    isTracking=true; activeZone=r; endLat=fLat; endLon=fLon; zoneTotalKm=totKm||0;
    startTime=Date.now(); distanceKm=0; lastCoords=null;
    currentLimit = r ? (isTruck ? r.at(7) : r.at(6)) : null;
    renderLimitSign(currentLimit);
    const el = document.getElementById('avgSpeed');
    el.innerText = '0'; el.classList.remove('over');
    updateGauge(0, currentLimit, null);
    const b = document.getElementById('toggleBtn');
    b.innerText='СТОП'; b.classList.add('stop');
    document.getElementById('zoneInfo').innerText = r ? r.at(0) : 'Ручной замер';
    clearInterval(timerId); timerId = setInterval(updateUI, 250);
}

function stopTracking(reason){
    isTracking=false; endLat=null; endLon=null;
    clearInterval(timerId); clearInterval(simTimer);
    const b = document.getElementById('toggleBtn');
    b.innerText='СТАРТ ВРУЧНУЮ'; b.classList.remove('stop');
    document.getElementById('zoneInfo').innerText = reason;
}

function onPos(pos){
    const lat=pos.coords.latitude, lon=pos.coords.longitude, acc=pos.coords.accuracy, spd=pos.coords.speed;
    let h = pos.coords.heading;
    if(acc > 30) return;

    if((h===null || isNaN(h) || h<0) && prevNavCoords){
        if(distKm(prevNavCoords.lat,prevNavCoords.lon,lat,lon)>0.005) h=getBearing(prevNavCoords.lat,prevNavCoords.lon,lat,lon);
    }

if(!prevNavCoords || distKm(prevNavCoords.lat,prevNavCoords.lon,lat,lon)>0.005) prevNavCoords={lat,lon};
const hTxt = (h!==null && !isNaN(h) && h>=0) ? ' | Курс '+Math.round(h)+'°' : '';
document.getElementById('status').innerText = 'GPS (±'+Math.round(acc)+' м)'+hTxt;
    if (!isTracking && autoMode && h !== null && !isNaN(h) && h >= 0) {
        for (let i = 0; i < Z.length; i++) {
            const r = Z.at(i);
            const ib = r.at(1) === 1;
            const sl = r.at(2), sn = r.at(3), el = r.at(4), en = r.at(5);
            const tl = distKm(sl, sn, el, en);
            const ds = distKm(lat, lon, sl, sn);
            const de = distKm(lat, lon, el, en);

            const startOk = ds <= 0.06 && angleDiff(h, getBearing(sl, sn, el, en)) <= 45;
            const midOk = (ds + de) <= (tl * 1.15 + 0.2) && de > 0.08 && angleDiff(h, getBearing(lat, lon, el, en)) <= 45;
            if (startOk || midOk) {
                startTracking(r, el, en, tl);
                break;
            }

            if (ib) {
                const revStartOk = de <= 0.06 && angleDiff(h, getBearing(el, en, sl, sn)) <= 45;
                const revMidOk = (ds + de) <= (tl * 1.15 + 0.2) && ds > 0.08 && angleDiff(h, getBearing(lat, lon, sl, sn)) <= 45;
                if (revStartOk || revMidOk) {
                    startTracking(r, sl, sn, tl);
                    break;
                }
            }
        }
    }

if(isTracking){
if(lastCoords && isMovingByIMU){
const d = distKm(lastCoords.lat,lastCoords.lon,lat,lon);
if(d > 0.002) distanceKm += d;
}
lastCoords = {lat,lon}; updateUI();
if(endLat!==null && autoMode && distanceKm>0.2){
if(distKm(lat,lon,endLat,endLon)<=0.06) stopTracking('Финиш: '+(activeZone?activeZone.at(0):''));
}
}
}
function updateUI(){
const sec = (Date.now() - startTime) / 1000;
const m = String(Math.floor(sec/60)).padStart(2,'0'), s = String(Math.floor(sec%60)).padStart(2,'0');
document.getElementById('time').innerText = m+':'+s;
document.getElementById('distance').innerText = distanceKm.toFixed(2)+' км';
if(sec > 1){
const avg = Math.round(distanceKm / (sec/3600));
const el = document.getElementById('avgSpeed');
el.innerText = avg;
let targetReduce = null;
if(currentLimit && avg > currentLimit + 8){
el.classList.add('over');
const safeLim = currentLimit + 8;
const remDist = zoneTotalKm - distanceKm;
if(remDist > 0.1){
const remHours = (zoneTotalKm / safeLim) - (sec / 3600);
targetReduce = remHours > 0 ? Math.max(20, Math.floor(remDist / remHours)) : 20;
} else {
targetReduce = safeLim;
}
} else {
el.classList.remove('over');
}
updateGauge(avg, currentLimit, targetReduce);
}
}
function runSim(){
clearInterval(simTimer);
if(isTracking) stopTracking('Сброс теста');
resetMetrics(); autoMode=true; updateAutoBtn(); simStep++;
if(simStep % 2 === 1){
document.getElementById('zoneInfo').innerText = 'ТЕСТ 1: Встречная камера (курс 249°)';
onPos({coords:{latitude:54.051916,longitude:28.094659,accuracy:5,speed:30,heading:249}});
setTimeout(()=>{if(!isTracking)document.getElementById('zoneInfo').innerText='УСПЕХ: Встречка проигнорирована!';},1000);
}else{
document.getElementById('zoneInfo').innerText = 'ТЕСТ 2: Попутный въезд на Р-53 (курс 69°)';
const sLat=54.051916, sLon=28.094659, eLat=54.069790, eLon=28.181885;
const totalD = distKm(sLat,sLon,eLat,eLon);
let p = 0;
onPos({coords:{latitude:sLat,longitude:sLon,accuracy:5,speed:38,heading:69}});
simTimer = setInterval(()=>{
const stepP = 0.1;
p += stepP;
const simKmh = p <= 0.5 ? 138 : 95;
const stepKm = totalD * stepP;
const stepMs = (stepKm / simKmh) * 3600 * 1000;
startTime -= (stepMs - 700);
const lat = sLat + (eLat - sLat)*Math.min(1,p);
const lon = sLon + (eLon - sLon)*Math.min(1,p);
onPos({coords:{latitude:lat,longitude:lon,accuracy:5,speed:simKmh/3.6,heading:69}});
if(p >= 1) clearInterval(simTimer);
}, 700);
}
}