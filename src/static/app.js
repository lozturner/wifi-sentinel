// WiFi Sentinel - Dashboard UI
// =============================

let ws = null;
let devices = [];
let floorPlan = null;
let presence = {};
let events = [];
let selectedDevice = null;
let currentFilter = 'all';
let currentView = 'floorplan';
let editMode = 'view';
let drawStart = null;
let tempRoom = null;
let backgroundImage = null;
let canvas, ctx;
let sensingData = null; // Real-time CSI/RSSI sensing data

// ============================================================
// TOAST NOTIFICATIONS
// ============================================================
function showToast(message, type = 'info', duration = 3000) {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = 'toast toast-' + type;
    toast.textContent = message;
    container.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('show'));
    setTimeout(() => {
        toast.classList.remove('show');
        setTimeout(() => toast.remove(), 300);
    }, duration);
}

// ============================================================
// WEBSOCKET
// ============================================================
function connectWS() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);

    ws.onopen = () => {
        setStatus('Live', 'live');
        setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'ping' }));
            }
        }, 15000);
    };

    ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.type === 'init' || msg.type === 'update') {
            devices = msg.devices || devices;
            if (msg.floor_plan) floorPlan = msg.floor_plan;
            if (msg.presence) presence = msg.presence;
            if (msg.events) events = msg.events;
            if (msg.summary) updateStats(msg.summary);
            if (msg.scan) updateScanInfo(msg.scan);
            // Scan change alerts
            if (msg.changes && msg.changes.changes) {
                msg.changes.new_devices.forEach(d => showToast('New device: ' + (d.name || d.mac), 'info'));
                msg.changes.disappeared_devices.forEach(d => showToast('Device gone: ' + (d.name || d.mac), 'warn'));
            }
            hideScanProgress();
            renderCurrentView();
        }
        // Sensing data stream
        if (msg.type === 'sensing') {
            sensingData = msg;
            if (currentView === 'sensing') renderSensingView();
            if (currentView === 'floorplan') renderCanvas(); // Update signal overlay
        }
    };

    ws.onclose = () => {
        setStatus('Disconnected', 'error');
        setTimeout(connectWS, 3000);
    };
    ws.onerror = () => setStatus('Error', 'error');
}

function setStatus(text, cls) {
    const el = document.getElementById('scan-status');
    el.textContent = text;
    el.className = 'status-badge ' + (cls || '');
}

function updateStats(summary) {
    document.getElementById('device-count').textContent = `Devices: ${summary.total}`;
    document.getElementById('online-count').textContent = `Online: ${summary.online}`;
}

function updateScanInfo(scan) {
    document.getElementById('scan-number').textContent = `Scan: #${scan.number}`;
}

// ============================================================
// VIEW SWITCHER
// ============================================================
function switchView(viewName) {
    currentView = viewName;
    document.querySelectorAll('.view-tab').forEach(t => t.classList.toggle('active', t.dataset.view === viewName));
    document.querySelectorAll('.view-content').forEach(v => {
        v.classList.toggle('active', v.id === 'view-' + viewName);
        v.classList.toggle('hidden', v.id !== 'view-' + viewName);
    });
    // Show floor plan toolbar only in floorplan view
    const toolbar = document.getElementById('floor-plan-toolbar');
    if (toolbar) toolbar.classList.toggle('hidden', viewName !== 'floorplan');
    renderCurrentView();
}

function renderCurrentView() {
    renderDeviceList();
    renderPresence();
    renderEvents();
    switch (currentView) {
        case 'floorplan': renderCanvas(); break;
        case 'table': renderTableView(); break;
        case 'topology3d': renderTopology3D(); break;
        case 'arena': renderArenaView(); break;
        case 'latent': renderLatentSpace(); break;
        case 'hilbert': renderHilbertView(); break;
        case 'wireshark': /* rendered on tab switch only */ break;
        case 'sensing': renderSensingView(); break;
    }
}

// ============================================================
// DEVICE LIST
// ============================================================
function renderDeviceList() {
    const container = document.getElementById('device-list');
    let filtered = devices;
    if (currentFilter === 'online') filtered = devices.filter(d => d.online);
    else if (currentFilter === 'wireless') filtered = devices.filter(d => d.connection === 'Wireless');
    else if (currentFilter === 'cabled') filtered = devices.filter(d => d.connection === 'Cabled');

    filtered.sort((a, b) => {
        if (a.online !== b.online) return b.online - a.online;
        return (a.custom_name || a.name).localeCompare(b.custom_name || b.name);
    });

    container.innerHTML = filtered.map(d => {
        const name = d.custom_name || d.name || 'Unknown';
        const status = d.online ? 'online' : 'offline';
        const sel = selectedDevice === d.mac ? ' selected' : '';
        const rssiStr = d.rssi != null ? `<span class="rssi">${d.rssi}dBm</span>` : '';
        const typeIcon = getTypeIcon(d.type);
        return `<div class="device-card ${status}${sel}" onclick="selectDevice('${d.mac}')" ondblclick="editDeviceName('${d.mac}')">
            <div class="device-name">${typeIcon} ${escHtml(name)}</div>
            <div class="device-meta">
                <span class="conn-type">${d.connection}</span>
                ${rssiStr}
                <span class="vendor">${escHtml(d.vendor || '')}</span>
            </div>
            <div class="device-meta">
                <span>${d.ip || 'No IP'}</span>
                <span>${d.mac}</span>
            </div>
        </div>`;
    }).join('');
}

function getTypeIcon(type) {
    const icons = { phone: '&#x1F4F1;', tablet: '&#x1F4F1;', laptop: '&#x1F4BB;', pc: '&#x1F5A5;', tv_box: '&#x1F4FA;', iot: '&#x1F50C;', router: '&#x1F4E1;', booster: '&#x1F4F6;', unknown: '&#x2753;' };
    return icons[type] || icons.unknown;
}

function selectDevice(mac) {
    selectedDevice = selectedDevice === mac ? null : mac;
    renderDeviceList();
    if (currentView === 'floorplan') renderCanvas();
}

function editDeviceName(mac) {
    const dev = devices.find(d => d.mac === mac);
    if (!dev) return;
    const name = prompt('Custom name for this device:', dev.custom_name || dev.name || '');
    if (name !== null) {
        fetch(`/api/device/${mac}/name`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
    }
}

// Filter buttons
document.querySelectorAll('.filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        currentFilter = btn.dataset.filter;
        renderDeviceList();
    });
});

// ============================================================
// FLOOR PLAN CANVAS
// ============================================================
function initCanvas() {
    canvas = document.getElementById('floor-canvas');
    ctx = canvas.getContext('2d');
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);
    canvas.addEventListener('mousedown', onCanvasMouseDown);
    canvas.addEventListener('mousemove', onCanvasMouseMove);
    canvas.addEventListener('mouseup', onCanvasMouseUp);
}

function resizeCanvas() {
    const container = document.getElementById('view-floorplan');
    if (!container) return;
    canvas.width = container.clientWidth;
    canvas.height = container.clientHeight;
    if (currentView === 'floorplan') renderCanvas();
}

function renderCanvas() {
    if (!ctx) return;
    const w = canvas.width, h = canvas.height;
    ctx.fillStyle = '#0a0e17';
    ctx.fillRect(0, 0, w, h);
    if (backgroundImage) { ctx.globalAlpha = 0.3; ctx.drawImage(backgroundImage, 0, 0, w, h); ctx.globalAlpha = 1; }
    // Grid
    ctx.strokeStyle = '#1e293b'; ctx.lineWidth = 0.5;
    for (let x = 0; x < w; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
    for (let y = 0; y < h; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
    if (floorPlan && floorPlan.rooms) floorPlan.rooms.forEach(r => drawRoom(r));
    if (tempRoom) { ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 2; ctx.setLineDash([5, 5]); ctx.strokeRect(tempRoom.x, tempRoom.y, tempRoom.w, tempRoom.h); ctx.setLineDash([]); }
    drawHeatMap();
    if (floorPlan && floorPlan.router_pos) drawAccessPoint(floorPlan.router_pos.x, floorPlan.router_pos.y, '#22d3ee', 'Router');
    if (floorPlan && floorPlan.booster_pos) drawAccessPoint(floorPlan.booster_pos.x, floorPlan.booster_pos.y, '#a855f7', 'Booster');
    drawDevicePositions();
    drawSignalOverlay();
}

function drawSignalOverlay() {
    if (!sensingData || !floorPlan) return;
    const signal = sensingData.signal || {};
    const paths = signal.signal_paths || {};

    // Draw signal paths between sensors
    const routerPos = floorPlan.router_pos;
    const boosterPos = floorPlan.booster_pos;
    // Use ESP32 position from signal processor, or fall back to a default
    const esp32Pos = signal.esp32_position || (floorPlan.device_positions && floorPlan.device_positions['esp32']) || null;

    if (routerPos && esp32Pos) {
        const disruption = paths.esp32_router || 0;
        drawSignalPath(esp32Pos, routerPos, disruption, 'ESP32-Router');
    }
    if (boosterPos && esp32Pos) {
        const disruption = paths.esp32_booster || 0;
        drawSignalPath(esp32Pos, boosterPos, disruption, 'ESP32-Booster');
    }
    if (routerPos && boosterPos) {
        const disruption = paths.router_booster || 0;
        drawSignalPath(routerPos, boosterPos, disruption, '');
    }

    // Draw estimated person position
    const personPos = signal.person_position;
    if (personPos && (signal.presence_confidence || 0) > 20) {
        const conf = signal.presence_confidence / 100;
        const pulse = 0.5 + 0.5 * Math.sin(Date.now() / 500);

        // Outer glow
        ctx.beginPath();
        ctx.arc(personPos.x, personPos.y, 20 + pulse * 10, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(239, 68, 68, ${0.1 * conf})`;
        ctx.fill();

        // Inner dot
        ctx.beginPath();
        ctx.arc(personPos.x, personPos.y, 8, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(239, 68, 68, ${0.5 + conf * 0.5})`;
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Label
        ctx.font = 'bold 11px Segoe UI';
        ctx.fillStyle = '#ef4444';
        ctx.textAlign = 'center';
        ctx.fillText('Person', personPos.x, personPos.y - 14);
    }

    // Draw ESP32 sensor position
    if (esp32Pos) {
        ctx.beginPath();
        ctx.arc(esp32Pos.x, esp32Pos.y, 7, 0, Math.PI * 2);
        ctx.fillStyle = '#f59e0b';
        ctx.fill();
        ctx.strokeStyle = '#0a0e17';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.font = 'bold 10px Segoe UI';
        ctx.fillStyle = '#f59e0b';
        ctx.textAlign = 'center';
        ctx.fillText('ESP32', esp32Pos.x, esp32Pos.y - 12);
    }
}

function drawSignalPath(from, to, disruption, label) {
    // Color: green (clear) -> red (disrupted)
    const r = Math.floor(34 + disruption * 205);
    const g = Math.floor(197 - disruption * 150);
    const b = Math.floor(94 - disruption * 50);

    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${0.3 + disruption * 0.5})`;
    ctx.lineWidth = 2 + disruption * 3;
    ctx.setLineDash(disruption > 0.3 ? [8, 4] : []);
    ctx.stroke();
    ctx.setLineDash([]);

    // Disruption animation particles
    if (disruption > 0.2) {
        const t = (Date.now() / 1000) % 1;
        const px = from.x + (to.x - from.x) * t;
        const py = from.y + (to.y - from.y) * t;
        ctx.beginPath();
        ctx.arc(px, py, 3 + disruption * 4, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${0.5 * disruption})`;
        ctx.fill();
    }
}

function drawRoom(room) {
    ctx.fillStyle = 'rgba(30, 41, 59, 0.5)';
    ctx.fillRect(room.x, room.y, room.w, room.h);
    ctx.strokeStyle = '#334155'; ctx.lineWidth = 2;
    ctx.strokeRect(room.x, room.y, room.w, room.h);
    if (room.name) { ctx.font = '12px Segoe UI'; ctx.fillStyle = '#94a3b8'; ctx.textAlign = 'center'; ctx.fillText(room.name, room.x + room.w / 2, room.y + room.h / 2 + 4); }
}

function drawAccessPoint(x, y, color, label) {
    for (let r = 1; r <= 3; r++) { ctx.beginPath(); ctx.arc(x, y, r * 30, 0, Math.PI * 2); ctx.strokeStyle = color; ctx.globalAlpha = 0.15 / r; ctx.lineWidth = 1.5; ctx.stroke(); }
    ctx.globalAlpha = 1;
    ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill(); ctx.strokeStyle = '#0a0e17'; ctx.lineWidth = 2; ctx.stroke();
    ctx.font = 'bold 11px Segoe UI'; ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.fillText(label, x, y - 14);
}

function drawHeatMap() {
    if (!floorPlan || !floorPlan.rooms) return;
    const roomCounts = {};
    devices.forEach(d => { if (d.online && d.zone) roomCounts[d.zone] = (roomCounts[d.zone] || 0) + 1; });
    floorPlan.rooms.forEach(room => {
        const count = roomCounts[room.name] || 0;
        if (count > 0) {
            const intensity = Math.min(count / 5, 1);
            const r = Math.floor(34 + intensity * 205), g = Math.floor(211 - intensity * 140), b = Math.floor(238 - intensity * 200);
            ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${0.1 + intensity * 0.2})`;
            ctx.fillRect(room.x, room.y, room.w, room.h);
            ctx.font = 'bold 16px Segoe UI'; ctx.fillStyle = `rgb(${r}, ${g}, ${b})`; ctx.textAlign = 'center';
            ctx.fillText(count, room.x + room.w / 2, room.y + room.h / 2 + 20);
        }
    });
    const onlineWithRssi = devices.filter(d => d.online && d.rssi != null);
    if (onlineWithRssi.length > 0 && floorPlan.router_pos) drawRSSIHeat(floorPlan.router_pos, onlineWithRssi);
}

function drawRSSIHeat(apPos, devicesWithRssi) {
    devicesWithRssi.forEach(d => {
        const pos = floorPlan.device_positions?.[d.mac];
        if (!pos) return;
        const strength = Math.max(0, Math.min(1, (d.rssi + 90) / 60));
        const radius = 30 + strength * 40;
        const grad = ctx.createRadialGradient(pos.x, pos.y, 0, pos.x, pos.y, radius);
        grad.addColorStop(0, strength > 0.6 ? 'rgba(34,197,94,0.2)' : strength > 0.3 ? 'rgba(234,179,8,0.2)' : 'rgba(239,68,68,0.2)');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad; ctx.beginPath(); ctx.arc(pos.x, pos.y, radius, 0, Math.PI * 2); ctx.fill();
    });
}

function drawDevicePositions() {
    if (!floorPlan || !floorPlan.device_positions) return;
    devices.forEach(d => {
        const pos = floorPlan.device_positions[d.mac];
        if (!pos) return;
        const color = d.online ? '#22c55e' : '#ef4444';
        const name = d.custom_name || d.name || '?';
        if (d.online) {
            const pulse = 0.5 + 0.5 * Math.sin(Date.now() / 1000 * 2);
            ctx.beginPath(); ctx.arc(pos.x, pos.y, 10 + pulse * 5, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(34,197,94,${0.1 * pulse})`; ctx.fill();
        }
        ctx.beginPath(); ctx.arc(pos.x, pos.y, 6, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
        if (selectedDevice === d.mac) { ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 2; ctx.stroke(); }
        ctx.font = '10px Segoe UI'; ctx.fillStyle = '#e2e8f0'; ctx.textAlign = 'center';
        ctx.fillText(name.substring(0, 15), pos.x, pos.y - 10);
    });
}

// Canvas interaction
function onCanvasMouseDown(e) {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    if (editMode === 'draw') { drawStart = { x, y }; tempRoom = { x, y, w: 0, h: 0 }; }
    else if (editMode === 'place' && selectedDevice) {
        if (!floorPlan.device_positions) floorPlan.device_positions = {};
        floorPlan.device_positions[selectedDevice] = { x, y };
        saveFloorPlan(); renderCanvas();
        showToast('Device placed!', 'info');
    }
    else if (editMode === 'router') { floorPlan.router_pos = { x, y }; saveFloorPlan(); renderCanvas(); showToast('Router placed!', 'info'); }
    else if (editMode === 'booster') { floorPlan.booster_pos = { x, y }; saveFloorPlan(); renderCanvas(); showToast('Booster placed!', 'info'); }
}

function onCanvasMouseMove(e) {
    if (editMode !== 'draw' || !drawStart) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    tempRoom = { x: Math.min(drawStart.x, x), y: Math.min(drawStart.y, y), w: Math.abs(x - drawStart.x), h: Math.abs(y - drawStart.y) };
    renderCanvas();
}

function onCanvasMouseUp(e) {
    if (editMode !== 'draw' || !drawStart) return;
    if (tempRoom && tempRoom.w > 20 && tempRoom.h > 20) {
        document.getElementById('room-label-input').classList.remove('hidden');
        document.getElementById('room-name').focus();
    } else { tempRoom = null; drawStart = null; }
}

function confirmRoom() {
    const name = document.getElementById('room-name').value.trim() || 'Room';
    if (!floorPlan.rooms) floorPlan.rooms = [];
    floorPlan.rooms.push({ ...tempRoom, name });
    tempRoom = null; drawStart = null;
    document.getElementById('room-label-input').classList.add('hidden');
    document.getElementById('room-name').value = '';
    saveFloorPlan(); renderCanvas();
    showToast('Room "' + name + '" created!', 'info');
}

function cancelRoom() {
    tempRoom = null; drawStart = null;
    document.getElementById('room-label-input').classList.add('hidden');
    document.getElementById('room-name').value = '';
    renderCanvas();
}

function setMode(mode) {
    editMode = mode;
    document.querySelectorAll('#floor-plan-toolbar .btn').forEach(b => b.classList.remove('active'));
    const el = document.getElementById('btn-' + mode);
    if (el) el.classList.add('active');
    canvas.style.cursor = mode === 'view' ? 'default' : mode === 'draw' ? 'crosshair' : 'cell';
    // Mode indicator
    const indicator = document.getElementById('mode-indicator');
    if (mode === 'view') { indicator.classList.add('hidden'); }
    else { indicator.classList.remove('hidden'); indicator.textContent = mode.toUpperCase() + ' MODE'; }
    // Toast feedback
    if (mode === 'draw') showToast('Click and drag on the canvas to draw a room', 'info');
    else if (mode === 'place') {
        if (!selectedDevice) { showToast('Select a device from the left panel first, then click canvas', 'warn'); editMode = 'view'; setMode('view'); return; }
        const dev = devices.find(d => d.mac === selectedDevice);
        showToast('Click on canvas to place ' + (dev ? (dev.custom_name || dev.name) : 'device'), 'info');
    }
    else if (mode === 'router') showToast('Click on canvas to place the router', 'info');
    else if (mode === 'booster') showToast('Click on canvas to place the booster', 'info');
}

function uploadFloorPlan(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
        const img = new Image();
        img.onload = () => { backgroundImage = img; floorPlan.background_image = e.target.result; saveFloorPlan(); renderCanvas(); showToast('Floor plan image uploaded!', 'info'); };
        img.src = e.target.result;
    };
    reader.readAsDataURL(file);
}

function clearFloorPlan() {
    if (!confirm('Clear entire floor plan?')) return;
    floorPlan.rooms = []; floorPlan.device_positions = {}; floorPlan.background_image = null; backgroundImage = null;
    saveFloorPlan(); renderCanvas();
}

function saveFloorPlan() {
    fetch('/api/floor_plan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(floorPlan) });
}

// ============================================================
// TABLE VIEW
// ============================================================
let tableSortCol = 'name';
let tableSortAsc = true;

function renderTableView() {
    const container = document.getElementById('view-table');
    if (currentView !== 'table') return;

    const searchVal = (document.getElementById('table-search')?.value || '').toLowerCase();
    let filtered = devices.filter(d => {
        if (!searchVal) return true;
        const haystack = ((d.custom_name || '') + (d.name || '') + (d.mac || '') + (d.ip || '') + (d.vendor || '') + (d.type || '')).toLowerCase();
        return haystack.includes(searchVal);
    });

    // Sort
    filtered.sort((a, b) => {
        let va, vb;
        switch (tableSortCol) {
            case 'name': va = (a.custom_name || a.name || '').toLowerCase(); vb = (b.custom_name || b.name || '').toLowerCase(); break;
            case 'mac': va = a.mac; vb = b.mac; break;
            case 'ip': va = a.ip || ''; vb = b.ip || ''; break;
            case 'connection': va = a.connection; vb = b.connection; break;
            case 'rssi': va = a.rssi || -999; vb = b.rssi || -999; break;
            case 'vendor': va = (a.vendor || '').toLowerCase(); vb = (b.vendor || '').toLowerCase(); break;
            case 'type': va = a.type || ''; vb = b.type || ''; break;
            case 'status': va = a.online ? 1 : 0; vb = b.online ? 1 : 0; break;
            case 'latency': va = a.latency || 9999; vb = b.latency || 9999; break;
            default: va = ''; vb = '';
        }
        if (typeof va === 'number') return tableSortAsc ? va - vb : vb - va;
        return tableSortAsc ? String(va).localeCompare(String(vb)) : String(vb).localeCompare(String(va));
    });

    const arrow = (col) => tableSortCol === col ? (tableSortAsc ? ' &#9650;' : ' &#9660;') : '';
    const cols = [
        { key: 'status', label: 'Status' }, { key: 'name', label: 'Name' }, { key: 'mac', label: 'MAC' },
        { key: 'ip', label: 'IP' }, { key: 'connection', label: 'Conn' }, { key: 'rssi', label: 'RSSI' },
        { key: 'vendor', label: 'Vendor' }, { key: 'type', label: 'Type' }, { key: 'latency', label: 'Latency' }
    ];

    container.innerHTML = `
        <div class="table-controls">
            <input type="text" id="table-search" placeholder="Search devices..." value="${escHtml(searchVal)}" oninput="renderTableView()">
            <button class="btn" onclick="exportCSV()">Export CSV</button>
        </div>
        <div class="table-scroll">
        <table class="data-table">
            <thead><tr>${cols.map(c => `<th onclick="sortTable('${c.key}')">${c.label}${arrow(c.key)}</th>`).join('')}</tr></thead>
            <tbody>${filtered.map(d => `<tr class="${d.online ? '' : 'offline-row'}">
                <td>${d.online ? '<span class="dot-online"></span>' : '<span class="dot-offline"></span>'}</td>
                <td>${escHtml(d.custom_name || d.name || 'Unknown')}</td>
                <td class="mono">${d.mac}</td>
                <td class="mono">${d.ip || '-'}</td>
                <td>${d.connection}</td>
                <td>${d.rssi != null ? d.rssi + ' dBm' : '-'}</td>
                <td>${escHtml(d.vendor || '-')}</td>
                <td>${d.type || '-'}</td>
                <td>${d.latency != null ? d.latency + 'ms' : '-'}</td>
            </tr>`).join('')}</tbody>
        </table>
        </div>`;
}

function sortTable(col) {
    if (tableSortCol === col) tableSortAsc = !tableSortAsc;
    else { tableSortCol = col; tableSortAsc = true; }
    renderTableView();
}

function exportCSV() {
    const headers = ['Status', 'Name', 'MAC', 'IP', 'Connection', 'RSSI', 'Vendor', 'Type', 'Latency'];
    const rows = devices.map(d => [
        d.online ? 'Online' : 'Offline', d.custom_name || d.name || 'Unknown', d.mac,
        d.ip || '', d.connection, d.rssi != null ? d.rssi : '', d.vendor || '',
        d.type || '', d.latency != null ? d.latency : ''
    ]);
    let csv = headers.join(',') + '\n' + rows.map(r => r.map(v => '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'wifi-sentinel-devices.csv';
    a.click();
}

// ============================================================
// 3D TOPOLOGY (THREE.JS)
// ============================================================
let threeScene, threeCamera, threeRenderer, threeControls;
let threeInitialized = false;
let threeAnimating = false;

function initThreeJS() {
    if (typeof THREE === 'undefined') {
        document.getElementById('view-topology3d').innerHTML = '<div style="padding:40px;color:#94a3b8;text-align:center"><h3>Three.js not loaded</h3><p>Check your internet connection. Three.js is loaded from CDN.</p></div>';
        return false;
    }
    const container = document.getElementById('view-topology3d');
    const w = container.clientWidth, h = container.clientHeight;

    threeScene = new THREE.Scene();
    threeScene.background = new THREE.Color(0x0a0e17);

    threeCamera = new THREE.PerspectiveCamera(60, w / h, 0.1, 1000);
    threeCamera.position.set(0, 12, 18);
    threeCamera.lookAt(0, 0, 0);

    threeRenderer = new THREE.WebGLRenderer({ antialias: true });
    threeRenderer.setSize(w, h);
    threeRenderer.setPixelRatio(window.devicePixelRatio);
    container.innerHTML = '';
    container.appendChild(threeRenderer.domElement);

    threeControls = new THREE.OrbitControls(threeCamera, threeRenderer.domElement);
    threeControls.enableDamping = true;
    threeControls.dampingFactor = 0.05;

    // Lights
    threeScene.add(new THREE.AmbientLight(0x404050, 0.8));
    const pointLight = new THREE.PointLight(0x22d3ee, 1, 50);
    pointLight.position.set(0, 10, 0);
    threeScene.add(pointLight);

    // Ground grid
    const gridHelper = new THREE.GridHelper(30, 30, 0x1e293b, 0x1e293b);
    gridHelper.position.y = -0.5;
    threeScene.add(gridHelper);

    threeInitialized = true;
    if (!threeAnimating) { threeAnimating = true; animateThreeJS(); }
    return true;
}

function makeTextSprite(text, color) {
    const canvas2d = document.createElement('canvas');
    canvas2d.width = 256; canvas2d.height = 64;
    const ctx2d = canvas2d.getContext('2d');
    ctx2d.font = 'bold 24px Segoe UI';
    ctx2d.fillStyle = color || '#e2e8f0';
    ctx2d.textAlign = 'center';
    ctx2d.fillText(text.substring(0, 20), 128, 40);
    const texture = new THREE.CanvasTexture(canvas2d);
    const material = new THREE.SpriteMaterial({ map: texture, transparent: true });
    const sprite = new THREE.Sprite(material);
    sprite.scale.set(4, 1, 1);
    return sprite;
}

function renderTopology3D() {
    if (currentView !== 'topology3d') return;
    if (!threeInitialized && !initThreeJS()) return;

    // Resize check
    const container = document.getElementById('view-topology3d');
    const w = container.clientWidth, h = container.clientHeight;
    if (threeRenderer && (threeRenderer.domElement.width !== w || threeRenderer.domElement.height !== h)) {
        threeRenderer.setSize(w, h);
        threeCamera.aspect = w / h;
        threeCamera.updateProjectionMatrix();
    }

    // Clear old meshes (keep lights, grid, camera)
    const toRemove = [];
    threeScene.children.forEach(c => {
        if (c.type === 'Mesh' || c.type === 'Line' || c.type === 'Sprite') toRemove.push(c);
    });
    toRemove.forEach(c => { threeScene.remove(c); if (c.geometry) c.geometry.dispose(); if (c.material) c.material.dispose(); });

    // Router sphere
    const routerGeo = new THREE.SphereGeometry(0.8, 32, 32);
    const routerMat = new THREE.MeshPhongMaterial({ color: 0x22d3ee, emissive: 0x114466, shininess: 80 });
    const routerMesh = new THREE.Mesh(routerGeo, routerMat);
    threeScene.add(routerMesh);
    const routerLabel = makeTextSprite('Router', '#22d3ee');
    routerLabel.position.set(0, 1.5, 0);
    threeScene.add(routerLabel);

    // Booster sphere
    const boosterGeo = new THREE.SphereGeometry(0.6, 32, 32);
    const boosterMat = new THREE.MeshPhongMaterial({ color: 0xa855f7, emissive: 0x442266, shininess: 80 });
    const boosterMesh = new THREE.Mesh(boosterGeo, boosterMat);
    boosterMesh.position.set(5, 0, 0);
    threeScene.add(boosterMesh);
    const boosterLabel = makeTextSprite('Booster', '#a855f7');
    boosterLabel.position.set(5, 1.2, 0);
    threeScene.add(boosterLabel);

    // Device spheres
    const devList = devices.filter(d => d.type !== 'router' && d.type !== 'booster');
    const count = devList.length || 1;
    devList.forEach((d, i) => {
        const angle = (i / count) * Math.PI * 2;
        const isCabled = d.connection === 'Cabled';
        const radius = isCabled ? 5 : 8;
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        const y = isCabled ? -0.3 : 0;

        const size = d.online ? 0.35 : 0.2;
        const color = d.online ? 0x22c55e : 0xef4444;
        const geo = new THREE.SphereGeometry(size, 16, 16);
        const mat = new THREE.MeshPhongMaterial({ color, emissive: d.online ? 0x114422 : 0x441111 });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(x, y, z);
        threeScene.add(mesh);

        // Label
        const label = makeTextSprite(d.custom_name || d.name || '?', d.online ? '#22c55e' : '#ef4444');
        label.position.set(x, y + 0.8, z);
        threeScene.add(label);

        // Line to router or booster
        const target = (d.connection === 'Wireless' && i % 3 === 0) ? boosterMesh.position : routerMesh.position;
        const lineGeo = new THREE.BufferGeometry().setFromPoints([mesh.position, target]);
        const lineMat = new THREE.LineBasicMaterial({ color: d.online ? 0x22c55e : 0x333333, opacity: d.online ? 0.5 : 0.2, transparent: true });
        threeScene.add(new THREE.Line(lineGeo, lineMat));
    });
}

function animateThreeJS() {
    if (!threeAnimating) return;
    requestAnimationFrame(animateThreeJS);
    if (currentView === 'topology3d' && threeControls && threeRenderer) {
        threeControls.update();
        threeRenderer.render(threeScene, threeCamera);
    }
}

// ============================================================
// ARENA VIEW (3 sub-views)
// ============================================================
let arenaMode = 'topology'; // topology, bandwidth, command
let forceNodes = [];
let forceLinks = [];
let forceCanvas, forceCtx;
let forceDragging = null;
let forceComputed = false;

function renderArenaView() {
    if (currentView !== 'arena') return;
    const container = document.getElementById('view-arena');

    // Add sub-tabs if not present
    if (!document.getElementById('arena-subtabs')) {
        container.innerHTML = `
            <div id="arena-subtabs">
                <button class="view-tab active" onclick="setArenaMode('topology')">Force Topology</button>
                <button class="view-tab" onclick="setArenaMode('bandwidth')">Bandwidth Arena</button>
                <button class="view-tab" onclick="setArenaMode('command')">Command Center</button>
            </div>
            <canvas id="arena-canvas"></canvas>
            <div id="arena-command" class="hidden"></div>`;
        forceCanvas = document.getElementById('arena-canvas');
        forceCtx = forceCanvas.getContext('2d');
        forceCanvas.addEventListener('mousedown', onForceDragStart);
        forceCanvas.addEventListener('mousemove', onForceDragMove);
        forceCanvas.addEventListener('mouseup', onForceDragEnd);
        resizeArenaCanvas();
    }

    resizeArenaCanvas();
    if (arenaMode === 'topology') { initForceTopology(); renderForceTopology(); }
    else if (arenaMode === 'bandwidth') renderBandwidthArena();
    else if (arenaMode === 'command') renderCommandCenter();
}

function setArenaMode(mode) {
    arenaMode = mode;
    document.querySelectorAll('#arena-subtabs .view-tab').forEach((b, i) => b.classList.toggle('active', ['topology', 'bandwidth', 'command'][i] === mode));
    const arenaCanvas = document.getElementById('arena-canvas');
    const arenaCommand = document.getElementById('arena-command');
    if (mode === 'command') { arenaCanvas.classList.add('hidden'); arenaCommand.classList.remove('hidden'); }
    else { arenaCanvas.classList.remove('hidden'); arenaCommand.classList.add('hidden'); }
    forceComputed = false;
    renderArenaView();
}

function resizeArenaCanvas() {
    if (!forceCanvas) return;
    const container = document.getElementById('view-arena');
    forceCanvas.width = container.clientWidth;
    forceCanvas.height = container.clientHeight - 40;
}

// Force Topology
function initForceTopology() {
    if (forceComputed && forceNodes.length === devices.length + 2) return;
    const w = forceCanvas.width, h = forceCanvas.height;
    forceNodes = [];
    forceLinks = [];

    // Router at center
    forceNodes.push({ id: 'router', x: w / 2, y: h / 2, vx: 0, vy: 0, fixed: true, type: 'router', label: 'Router', color: '#22d3ee', radius: 18 });
    forceNodes.push({ id: 'booster', x: w / 2 + 100, y: h / 2, vx: 0, vy: 0, fixed: false, type: 'booster', label: 'Booster', color: '#a855f7', radius: 14 });
    forceLinks.push({ source: 0, target: 1 });

    devices.forEach((d, i) => {
        if (d.type === 'router' || d.type === 'booster') return;
        const angle = (i / (devices.length || 1)) * Math.PI * 2;
        const r = 150 + Math.random() * 80;
        forceNodes.push({
            id: d.mac, x: w / 2 + Math.cos(angle) * r, y: h / 2 + Math.sin(angle) * r,
            vx: 0, vy: 0, fixed: false, type: 'device', device: d,
            label: (d.custom_name || d.name || '?').substring(0, 12),
            color: d.online ? '#22c55e' : '#ef4444', radius: d.online ? 10 : 6
        });
        // Link to router or booster
        const target = (d.connection === 'Wireless' && i % 4 === 0) ? 1 : 0;
        forceLinks.push({ source: forceNodes.length - 1, target });
    });

    // Run force simulation
    for (let iter = 0; iter < 200; iter++) tickForce();
    forceComputed = true;
}

function tickForce() {
    const k = 0.01, repulsion = 5000, damping = 0.9;
    // Repulsion between all nodes
    for (let i = 0; i < forceNodes.length; i++) {
        for (let j = i + 1; j < forceNodes.length; j++) {
            const dx = forceNodes[j].x - forceNodes[i].x, dy = forceNodes[j].y - forceNodes[i].y;
            const dist = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
            const force = repulsion / (dist * dist);
            const fx = (dx / dist) * force, fy = (dy / dist) * force;
            if (!forceNodes[j].fixed) { forceNodes[j].vx += fx; forceNodes[j].vy += fy; }
            if (!forceNodes[i].fixed) { forceNodes[i].vx -= fx; forceNodes[i].vy -= fy; }
        }
    }
    // Attraction along links
    forceLinks.forEach(l => {
        const a = forceNodes[l.source], b = forceNodes[l.target];
        const dx = b.x - a.x, dy = b.y - a.y, dist = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
        const force = k * (dist - 120);
        const fx = (dx / dist) * force, fy = (dy / dist) * force;
        if (!a.fixed) { a.vx += fx; a.vy += fy; }
        if (!b.fixed) { b.vx -= fx; b.vy -= fy; }
    });
    // Apply velocity
    forceNodes.forEach(n => {
        if (n.fixed) return;
        n.vx *= damping; n.vy *= damping;
        n.x += n.vx; n.y += n.vy;
        n.x = Math.max(20, Math.min(forceCanvas.width - 20, n.x));
        n.y = Math.max(20, Math.min(forceCanvas.height - 20, n.y));
    });
}

function renderForceTopology() {
    if (!forceCtx) return;
    const w = forceCanvas.width, h = forceCanvas.height;
    forceCtx.fillStyle = '#0a0e17'; forceCtx.fillRect(0, 0, w, h);

    // Links
    forceLinks.forEach(l => {
        const a = forceNodes[l.source], b = forceNodes[l.target];
        forceCtx.beginPath(); forceCtx.moveTo(a.x, a.y); forceCtx.lineTo(b.x, b.y);
        forceCtx.strokeStyle = 'rgba(100,116,139,0.3)'; forceCtx.lineWidth = 1; forceCtx.stroke();
    });

    // Nodes
    forceNodes.forEach(n => {
        forceCtx.beginPath(); forceCtx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
        forceCtx.fillStyle = n.color; forceCtx.fill();
        forceCtx.strokeStyle = '#0a0e17'; forceCtx.lineWidth = 2; forceCtx.stroke();
        forceCtx.font = '10px Segoe UI'; forceCtx.fillStyle = '#e2e8f0'; forceCtx.textAlign = 'center';
        forceCtx.fillText(n.label, n.x, n.y - n.radius - 4);
    });
}

function onForceDragStart(e) {
    if (arenaMode !== 'topology') return;
    const rect = forceCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    forceDragging = forceNodes.find(n => Math.hypot(n.x - mx, n.y - my) < n.radius + 5) || null;
}
function onForceDragMove(e) {
    if (!forceDragging) return;
    const rect = forceCanvas.getBoundingClientRect();
    forceDragging.x = e.clientX - rect.left; forceDragging.y = e.clientY - rect.top;
    renderForceTopology();
}
function onForceDragEnd() { forceDragging = null; }

// Bandwidth Arena
function renderBandwidthArena() {
    if (!forceCtx) return;
    const w = forceCanvas.width, h = forceCanvas.height;
    forceCtx.fillStyle = '#0a0e17'; forceCtx.fillRect(0, 0, w, h);

    // Title
    forceCtx.font = 'bold 28px Segoe UI'; forceCtx.fillStyle = '#22d3ee'; forceCtx.textAlign = 'center';
    forceCtx.fillText('BANDWIDTH ARENA', w / 2, 40);

    // Sort by latency (lower = better)
    const sorted = devices.filter(d => d.online).sort((a, b) => (a.latency || 999) - (b.latency || 999));
    if (sorted.length === 0) {
        forceCtx.font = '14px Segoe UI'; forceCtx.fillStyle = '#94a3b8';
        forceCtx.fillText('No online devices with latency data', w / 2, h / 2);
        return;
    }

    const barH = Math.min(30, (h - 80) / sorted.length - 4);
    const maxBar = w - 200;
    const maxLatency = Math.max(...sorted.map(d => d.latency || 1));

    sorted.forEach((d, i) => {
        const y = 60 + i * (barH + 4);
        const latency = d.latency || maxLatency;
        const barW = maxBar * (1 - latency / (maxLatency + 1));
        const color = d.connection === 'Wireless' ? '#22d3ee' : '#22c55e';

        // Bar
        forceCtx.fillStyle = color;
        forceCtx.fillRect(140, y, Math.max(barW, 20), barH);

        // Glow on fastest
        if (i === 0) {
            forceCtx.shadowColor = color; forceCtx.shadowBlur = 15;
            forceCtx.fillRect(140, y, Math.max(barW, 20), barH);
            forceCtx.shadowBlur = 0;
            forceCtx.font = '16px Segoe UI'; forceCtx.fillText('\u{1F451}', 140 + barW + 10, y + barH - 4);
        }

        // Label
        forceCtx.font = '11px Segoe UI'; forceCtx.fillStyle = '#e2e8f0'; forceCtx.textAlign = 'right';
        forceCtx.fillText((d.custom_name || d.name || '?').substring(0, 15), 130, y + barH - 6);

        // Latency value
        forceCtx.textAlign = 'left'; forceCtx.fillStyle = '#94a3b8';
        forceCtx.fillText(latency + 'ms', 140 + Math.max(barW, 20) + 5, y + barH - 6);
    });
}

// Command Center
function renderCommandCenter() {
    const container = document.getElementById('arena-command');
    if (!container) return;
    const onlineCount = devices.filter(d => d.online).length;
    const offlineCount = devices.filter(d => !d.online).length;
    const wirelessCount = devices.filter(d => d.online && d.connection === 'Wireless').length;
    const cabledCount = devices.filter(d => d.online && d.connection === 'Cabled').length;
    const healthPct = devices.length > 0 ? Math.round((onlineCount / devices.length) * 100) : 0;

    const recentEvents = [...events].reverse().slice(0, 8);
    const deviceTicker = devices.filter(d => d.online).map(d =>
        `<span class="ticker-item">${getTypeIcon(d.type)} ${escHtml(d.custom_name || d.name || '?')}</span>`
    ).join('');

    container.innerHTML = `
        <div class="command-grid">
            <div class="command-panel">
                <div class="command-label">DEVICES ONLINE</div>
                <div class="command-stat-large" style="color:#22c55e">${onlineCount}</div>
                <div class="command-sub">of ${devices.length} total</div>
            </div>
            <div class="command-panel">
                <div class="command-label">WIRELESS / CABLED</div>
                <div class="command-stat-large" style="color:#22d3ee">${wirelessCount} / ${cabledCount}</div>
                <div class="command-sub">${offlineCount} offline</div>
            </div>
            <div class="command-panel">
                <div class="command-label">NETWORK HEALTH</div>
                <div class="health-gauge">
                    <svg viewBox="0 0 100 100" width="100" height="100">
                        <circle cx="50" cy="50" r="40" fill="none" stroke="#1e293b" stroke-width="8"/>
                        <circle cx="50" cy="50" r="40" fill="none" stroke="${healthPct > 70 ? '#22c55e' : healthPct > 40 ? '#eab308' : '#ef4444'}" stroke-width="8"
                            stroke-dasharray="${healthPct * 2.51} 251" stroke-dashoffset="0" transform="rotate(-90 50 50)"/>
                        <text x="50" y="55" text-anchor="middle" fill="#e2e8f0" font-size="18" font-weight="bold">${healthPct}%</text>
                    </svg>
                </div>
            </div>
            <div class="command-panel command-wide">
                <div class="command-label">DEVICE TICKER</div>
                <div class="ticker-scroll">${deviceTicker || '<span style="color:#94a3b8">No devices online</span>'}</div>
            </div>
            <div class="command-panel command-wide">
                <div class="command-label">RECENT EVENTS</div>
                <div class="command-events">${recentEvents.length ? recentEvents.map(e =>
                    `<div class="command-event"><span class="event-type ${e.event}">${e.event}</span> ${escHtml(e.person)} <span class="event-time">${new Date(e.timestamp).toLocaleTimeString()}</span></div>`
                ).join('') : '<div style="color:#94a3b8;padding:8px">No events yet</div>'}</div>
            </div>
        </div>
        <button class="btn btn-primary" onclick="document.documentElement.requestFullscreen()" style="margin:8px">Go Fullscreen</button>`;
}

// ============================================================
// HILBERT CURVE IP SPACE
// ============================================================
let hilbertCanvas, hilbertCtx;
let hilbertTooltip = null;

function hilbertD2XY(n, d) {
    let rx, ry, s, x = 0, y = 0, t = d;
    for (s = 1; s < n; s *= 2) {
        rx = 1 & (t / 2);
        ry = 1 & (t ^ rx);
        if (ry === 0) { if (rx === 1) { x = s - 1 - x; y = s - 1 - y; } let tmp = x; x = y; y = tmp; }
        x += s * rx; y += s * ry;
        t = Math.floor(t / 4);
    }
    return { x, y };
}

function renderHilbertView() {
    if (currentView !== 'hilbert') return;
    const container = document.getElementById('view-hilbert');

    if (!hilbertCanvas) {
        container.innerHTML = '<canvas id="hilbert-canvas"></canvas><div id="hilbert-tooltip" class="hidden"></div>';
        hilbertCanvas = document.getElementById('hilbert-canvas');
        hilbertCtx = hilbertCanvas.getContext('2d');
        hilbertTooltip = document.getElementById('hilbert-tooltip');
        hilbertCanvas.addEventListener('mousemove', onHilbertHover);
        hilbertCanvas.addEventListener('click', onHilbertClick);
    }

    const size = Math.min(container.clientWidth, container.clientHeight) - 20;
    hilbertCanvas.width = size; hilbertCanvas.height = size;
    hilbertCanvas.style.margin = '10px auto'; hilbertCanvas.style.display = 'block';

    const cellSize = size / 16;
    hilbertCtx.fillStyle = '#0a0e17'; hilbertCtx.fillRect(0, 0, size, size);

    // Build IP->device map
    const ipMap = {};
    devices.forEach(d => {
        if (d.ip) {
            const parts = d.ip.split('.');
            const lastOctet = parseInt(parts[3]);
            if (!isNaN(lastOctet)) ipMap[lastOctet] = d;
        }
    });

    for (let i = 0; i < 256; i++) {
        const { x, y } = hilbertD2XY(16, i);
        const px = x * cellSize, py = y * cellSize;
        const d = ipMap[i];

        if (i === 1) hilbertCtx.fillStyle = '#22d3ee'; // Router
        else if (d && d.online) hilbertCtx.fillStyle = '#22c55e';
        else if (d && !d.online) hilbertCtx.fillStyle = '#7f1d1d';
        else hilbertCtx.fillStyle = '#1e293b';

        hilbertCtx.fillRect(px + 0.5, py + 0.5, cellSize - 1, cellSize - 1);

        // Label for occupied IPs
        if (d) {
            hilbertCtx.font = '8px Segoe UI'; hilbertCtx.fillStyle = '#e2e8f0'; hilbertCtx.textAlign = 'center';
            hilbertCtx.fillText(i, px + cellSize / 2, py + cellSize / 2 + 3);
        }
    }

    // Title
    hilbertCtx.font = 'bold 14px Segoe UI'; hilbertCtx.fillStyle = '#94a3b8'; hilbertCtx.textAlign = 'left';
    hilbertCtx.fillText('192.168.0.0/24 - Hilbert Curve IP Space', 10, size - 5);
}

function onHilbertHover(e) {
    const rect = hilbertCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const cellSize = hilbertCanvas.width / 16;
    const cx = Math.floor(mx / cellSize), cy = Math.floor(my / cellSize);

    // Reverse hilbert to find IP
    for (let i = 0; i < 256; i++) {
        const { x, y } = hilbertD2XY(16, i);
        if (x === cx && y === cy) {
            const ip = '192.168.0.' + i;
            const d = devices.find(d => d.ip === ip);
            if (d) {
                hilbertTooltip.classList.remove('hidden');
                hilbertTooltip.style.left = (e.clientX + 10) + 'px';
                hilbertTooltip.style.top = (e.clientY - 30) + 'px';
                hilbertTooltip.textContent = `${ip} - ${d.custom_name || d.name || 'Unknown'} (${d.online ? 'Online' : 'Offline'})`;
            } else {
                hilbertTooltip.classList.remove('hidden');
                hilbertTooltip.style.left = (e.clientX + 10) + 'px';
                hilbertTooltip.style.top = (e.clientY - 30) + 'px';
                hilbertTooltip.textContent = `${ip} - Empty`;
            }
            return;
        }
    }
    hilbertTooltip.classList.add('hidden');
}

function onHilbertClick(e) {
    const rect = hilbertCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const cellSize = hilbertCanvas.width / 16;
    const cx = Math.floor(mx / cellSize), cy = Math.floor(my / cellSize);
    for (let i = 0; i < 256; i++) {
        const { x, y } = hilbertD2XY(16, i);
        if (x === cx && y === cy) {
            const ip = '192.168.0.' + i;
            const d = devices.find(d => d.ip === ip);
            if (d) selectDevice(d.mac);
            return;
        }
    }
}

// ============================================================
// LATENT SPACE
// ============================================================
let latentCanvas, latentCtx;
let latentPositions = null;

function computeLatentPositions() {
    if (devices.length === 0) return [];

    // Feature vectors
    const features = devices.map(d => [
        d.connection === 'Wireless' ? 0 : d.connection === 'Cabled' ? 1 : 0.5,
        d.rssi != null ? Math.max(0, Math.min(1, (d.rssi + 90) / 60)) : 0.5,
        d.latency != null ? Math.max(0, Math.min(1, d.latency / 500)) : 0.5,
        d.online ? 1 : 0,
        { router: 0, booster: 0.1, phone: 0.3, tablet: 0.4, laptop: 0.5, pc: 0.6, tv_box: 0.7, iot: 0.8, unknown: 1.0 }[d.type] || 0.5
    ]);

    // Pairwise distances in feature space
    const n = features.length;
    const targetDist = [];
    for (let i = 0; i < n; i++) {
        targetDist[i] = [];
        for (let j = 0; j < n; j++) {
            let sum = 0;
            for (let k = 0; k < features[i].length; k++) sum += (features[i][k] - features[j][k]) ** 2;
            targetDist[i][j] = Math.sqrt(sum);
        }
    }

    // Initialize random 2D positions
    const pos = features.map(() => [Math.random() * 2 - 1, Math.random() * 2 - 1]);

    // Force-based MDS
    for (let iter = 0; iter < 300; iter++) {
        const lr = 0.01 * (1 - iter / 300);
        for (let i = 0; i < n; i++) {
            for (let j = i + 1; j < n; j++) {
                const dx = pos[j][0] - pos[i][0], dy = pos[j][1] - pos[i][1];
                const curDist = Math.max(Math.sqrt(dx * dx + dy * dy), 0.001);
                const target = targetDist[i][j] * 2;
                const force = (curDist - target) * lr;
                const fx = (dx / curDist) * force, fy = (dy / curDist) * force;
                pos[i][0] += fx; pos[i][1] += fy;
                pos[j][0] -= fx; pos[j][1] -= fy;
            }
        }
    }
    return pos;
}

const typeColors = { router: '#22d3ee', booster: '#a855f7', phone: '#3b82f6', tablet: '#8b5cf6', laptop: '#f59e0b', pc: '#f97316', tv_box: '#ec4899', iot: '#10b981', unknown: '#64748b' };

function renderLatentSpace() {
    if (currentView !== 'latent') return;
    const container = document.getElementById('view-latent');

    if (!latentCanvas) {
        container.innerHTML = '<canvas id="latent-canvas"></canvas>';
        latentCanvas = document.getElementById('latent-canvas');
        latentCtx = latentCanvas.getContext('2d');
    }

    const w = container.clientWidth, h = container.clientHeight;
    latentCanvas.width = w; latentCanvas.height = h;

    latentCtx.fillStyle = '#0a0e17'; latentCtx.fillRect(0, 0, w, h);

    if (devices.length === 0) {
        latentCtx.font = '14px Segoe UI'; latentCtx.fillStyle = '#94a3b8'; latentCtx.textAlign = 'center';
        latentCtx.fillText('No devices to visualize', w / 2, h / 2);
        return;
    }

    latentPositions = computeLatentPositions();

    // Normalize to canvas
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    latentPositions.forEach(p => { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); });
    const pad = 60;
    const scaleX = (maxX - minX) > 0 ? (w - pad * 2) / (maxX - minX) : 1;
    const scaleY = (maxY - minY) > 0 ? (h - pad * 2) / (maxY - minY) : 1;

    // Axes
    latentCtx.strokeStyle = '#1e293b'; latentCtx.lineWidth = 1;
    latentCtx.beginPath(); latentCtx.moveTo(w / 2, 0); latentCtx.lineTo(w / 2, h); latentCtx.stroke();
    latentCtx.beginPath(); latentCtx.moveTo(0, h / 2); latentCtx.lineTo(w, h / 2); latentCtx.stroke();

    // Plot devices
    devices.forEach((d, i) => {
        const px = pad + (latentPositions[i][0] - minX) * scaleX;
        const py = pad + (latentPositions[i][1] - minY) * scaleY;
        const radius = d.online ? 8 : 5;
        const color = typeColors[d.type] || typeColors.unknown;

        latentCtx.beginPath(); latentCtx.arc(px, py, radius, 0, Math.PI * 2);
        latentCtx.fillStyle = color; latentCtx.globalAlpha = d.online ? 0.9 : 0.4; latentCtx.fill();
        latentCtx.globalAlpha = 1;
        latentCtx.strokeStyle = '#0a0e17'; latentCtx.lineWidth = 1.5; latentCtx.stroke();

        latentCtx.font = '9px Segoe UI'; latentCtx.fillStyle = '#e2e8f0'; latentCtx.textAlign = 'center';
        latentCtx.fillText((d.custom_name || d.name || '?').substring(0, 12), px, py - radius - 3);
    });

    // Legend
    let ly = 20;
    latentCtx.font = 'bold 11px Segoe UI'; latentCtx.fillStyle = '#94a3b8'; latentCtx.textAlign = 'left';
    latentCtx.fillText('LATENT SPACE', 10, ly); ly += 18;
    Object.entries(typeColors).forEach(([type, color]) => {
        latentCtx.beginPath(); latentCtx.arc(18, ly - 4, 5, 0, Math.PI * 2);
        latentCtx.fillStyle = color; latentCtx.fill();
        latentCtx.fillStyle = '#94a3b8'; latentCtx.font = '10px Segoe UI';
        latentCtx.fillText(type, 28, ly);
        ly += 16;
    });
}

// ============================================================
// WIRESHARK VIEW
// ============================================================
let wiresharkLoaded = false;

function renderWiresharkView() {
    if (currentView !== 'wireshark') return;
    if (wiresharkLoaded) return;
    wiresharkLoaded = true;

    const container = document.getElementById('view-wireshark');
    container.innerHTML = '<div style="padding:20px;color:#94a3b8">Loading Wireshark status...</div>';

    fetch('/api/wireshark/status').then(r => r.json()).then(status => {
        if (status.installed) {
            container.innerHTML = `
                <div class="wireshark-panel">
                    <h3 style="color:#22d3ee">Wireshark/tshark Detected</h3>
                    <p>Version: ${escHtml(status.version)} | Path: ${escHtml(status.path || 'N/A')}</p>
                    <div class="form-group form-inline">
                        <label>Capture Duration:</label>
                        <select id="capture-duration">
                            <option value="5">5 seconds</option>
                            <option value="10" selected>10 seconds</option>
                            <option value="30">30 seconds</option>
                            <option value="60">60 seconds</option>
                        </select>
                        <button class="btn btn-primary" onclick="startCapture()">Start Capture</button>
                    </div>
                    <div id="capture-status"></div>
                    <div id="capture-results"></div>
                </div>`;
        } else {
            const inst = status.install_instructions || {};
            container.innerHTML = `
                <div class="wireshark-panel">
                    <h3 style="color:#eab308">Wireshark Not Installed</h3>
                    <p>Install Wireshark to enable packet capture and analysis.</p>
                    <div class="install-commands">
                        <div class="install-cmd">
                            <code>${escHtml(inst.winget || '')}</code>
                            <button class="btn" onclick="navigator.clipboard.writeText('${escHtml(inst.winget || '')}');showToast('Copied!','info')">Copy</button>
                        </div>
                        <div class="install-cmd">
                            <code>${escHtml(inst.choco || '')}</code>
                            <button class="btn" onclick="navigator.clipboard.writeText('${escHtml(inst.choco || '')}');showToast('Copied!','info')">Copy</button>
                        </div>
                        <p style="margin-top:10px">Or download manually: <a href="${escHtml(inst.manual || '#')}" target="_blank" style="color:#22d3ee">${escHtml(inst.manual || '')}</a></p>
                        <p style="color:#94a3b8;font-size:12px">${escHtml(inst.note || '')}</p>
                    </div>
                    <button class="btn" onclick="wiresharkLoaded=false;renderWiresharkView();">Refresh Status</button>
                </div>`;
        }
    }).catch(() => {
        container.innerHTML = '<div style="padding:20px;color:#ef4444">Failed to check Wireshark status.</div>';
        wiresharkLoaded = false;
    });
}

function startCapture() {
    const duration = document.getElementById('capture-duration').value;
    const statusEl = document.getElementById('capture-status');
    statusEl.innerHTML = '<div class="capturing">Capturing packets... (' + duration + 's)</div>';

    fetch('/api/wireshark/capture', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ duration: parseInt(duration) })
    }).then(r => r.json()).then(() => pollCaptureStatus());
}

function pollCaptureStatus() {
    const statusEl = document.getElementById('capture-status');
    const resultsEl = document.getElementById('capture-results');

    fetch('/api/wireshark/capture/status').then(r => r.json()).then(data => {
        if (data.status === 'running') {
            setTimeout(pollCaptureStatus, 1000);
        } else if (data.status === 'complete' && data.result) {
            statusEl.innerHTML = '<div style="color:#22c55e">Capture complete!</div>';
            const r = data.result;
            const a = r.analysis || {};

            // Protocol pie chart
            let protocolHtml = '<h4>Protocols</h4><div class="protocol-bars">';
            const totalPkts = a.packet_count || 1;
            Object.entries(a.protocols || {}).sort((a, b) => b[1] - a[1]).slice(0, 10).forEach(([proto, count]) => {
                const pct = Math.round(count / totalPkts * 100);
                protocolHtml += `<div class="proto-bar"><span class="proto-name">${escHtml(proto)}</span><div class="proto-fill" style="width:${pct}%"></div><span class="proto-pct">${pct}%</span></div>`;
            });
            protocolHtml += '</div>';

            // Top talkers
            let talkersHtml = '<h4>Top Talkers</h4><table class="data-table"><thead><tr><th>IP</th><th>Bytes</th></tr></thead><tbody>';
            (a.top_talkers || []).slice(0, 10).forEach(t => {
                talkersHtml += `<tr><td class="mono">${escHtml(t.ip)}</td><td>${formatBytes(t.bytes)}</td></tr>`;
            });
            talkersHtml += '</tbody></table>';

            resultsEl.innerHTML = `
                <div class="capture-summary">
                    <span>Packets: ${r.packet_count || 0}</span>
                    <span>Total: ${formatBytes(a.total_bytes || 0)}</span>
                    <span>Duration: ${r.duration}s</span>
                </div>
                ${protocolHtml}${talkersHtml}`;
        } else {
            statusEl.innerHTML = '';
        }
    });
}

function formatBytes(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
}

// ============================================================
// PRESENCE PANEL
// ============================================================
function renderPresence() {
    const container = document.getElementById('presence-list');
    const people = Object.values(presence);
    if (people.length === 0) {
        container.innerHTML = '<div style="padding:12px;color:#94a3b8;font-size:12px">No people configured. Use Settings to add people and assign their devices.</div>';
        return;
    }
    container.innerHTML = people.map(p => {
        const cls = p.home ? '' : ' away';
        const status = p.home ? 'Home' : 'Away';
        const deviceInfo = p.devices.map(d => `${d.online ? '&#x1F7E2;' : '&#x1F534;'} ${escHtml(d.name)}`).join(', ');
        return `<div class="presence-card${cls}"><div class="presence-name">${escHtml(p.name)} - ${status}</div><div class="presence-status">${deviceInfo}</div></div>`;
    }).join('');
}

function renderEvents() {
    const container = document.getElementById('event-log');
    const sorted = [...events].reverse().slice(0, 50);
    if (sorted.length === 0) {
        container.innerHTML = '<div style="padding:12px;color:#94a3b8;font-size:12px">No events yet.</div>';
        return;
    }
    container.innerHTML = sorted.map(e => {
        const time = new Date(e.timestamp).toLocaleTimeString();
        return `<div class="event-item"><span><span class="event-type ${e.event}">${e.event}</span> ${escHtml(e.person)}</span><span class="event-time">${time}</span></div>`;
    }).join('');
}

// ============================================================
// SETTINGS
// ============================================================
function toggleSettings() {
    const modal = document.getElementById('settings-modal');
    modal.classList.toggle('hidden');
    if (!modal.classList.contains('hidden')) loadPeopleList();
}

function savePassword() {
    const pw = document.getElementById('admin-password').value;
    fetch('/api/config/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) })
    .then(() => { document.getElementById('password-status').textContent = 'Saved!'; setTimeout(() => document.getElementById('password-status').textContent = '', 2000); });
}

function saveScanInterval() {
    const val = document.getElementById('scan-interval').value;
    fetch('/api/config/scan_interval', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ interval: parseInt(val) }) })
    .then(() => showToast('Scan interval updated to ' + val + 's', 'info'));
}

function loadPeopleList() {
    fetch('/api/presence/people').then(r => r.json()).then(people => {
        const container = document.getElementById('people-list');
        const entries = Object.values(people);
        if (entries.length === 0) { container.innerHTML = '<div style="padding:8px;color:#94a3b8;font-size:12px">No people configured yet.</div>'; return; }
        container.innerHTML = entries.map(p => {
            const macs = (p.device_macs || []).join(', ');
            return `<div class="person-entry"><div><div class="person-name">${escHtml(p.name)}</div><div class="person-devices">${macs || 'No devices'}</div></div><div><button class="btn" onclick="assignDeviceToPerson('${escHtml(p.name)}')">+ Device</button><button class="btn btn-danger" onclick="removePerson('${escHtml(p.name)}')">X</button></div></div>`;
        }).join('');
    });
}

function addPerson() {
    const name = document.getElementById('new-person-name').value.trim();
    if (!name) return;
    fetch('/api/presence/people', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, device_macs: [] }) })
    .then(() => { document.getElementById('new-person-name').value = ''; loadPeopleList(); });
}

function removePerson(name) {
    if (!confirm(`Remove ${name}?`)) return;
    fetch(`/api/presence/people/${name}`, { method: 'DELETE' }).then(() => loadPeopleList());
}

function assignDeviceToPerson(personName) {
    const onlineDevs = devices.filter(d => d.online);
    const options = onlineDevs.map(d => `${d.custom_name || d.name} (${d.mac})`).join('\n');
    const mac = prompt(`Enter MAC address to assign to ${personName}:\n\nOnline:\n${options}`);
    if (!mac) return;
    fetch('/api/presence/people').then(r => r.json()).then(people => {
        const person = people[personName];
        if (!person) return;
        const macs = [...(person.device_macs || []), mac.trim().toLowerCase()];
        fetch('/api/presence/people', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: personName, device_macs: macs }) })
        .then(() => loadPeopleList());
    });
}

function loadWifiProfiles() {
    const container = document.getElementById('wifi-profiles-list');
    container.innerHTML = '<div style="color:#94a3b8">Loading...</div>';

    fetch('/api/wifi/status').then(r => r.json()).then(status => {
        if (!status.has_adapter) {
            container.innerHTML = '<div style="color:#eab308;padding:8px">No wireless adapter detected on this system. WiFi profiles require a wireless adapter.</div>';
            return;
        }
        fetch('/api/wifi/profiles').then(r => r.json()).then(data => {
            if (data.error) { container.innerHTML = `<div style="color:#eab308;padding:8px">${escHtml(data.message)}</div>`; return; }
            const profiles = data.profiles || [];
            if (profiles.length === 0) { container.innerHTML = '<div style="color:#94a3b8;padding:8px">No saved WiFi profiles found.</div>'; return; }
            container.innerHTML = '<table class="data-table"><thead><tr><th>Network</th><th>Password</th><th>Auth</th></tr></thead><tbody>' +
                profiles.map(p => `<tr><td>${escHtml(p.name)}</td><td><input type="password" value="${escHtml(p.password || 'N/A')}" readonly style="background:transparent;border:none;color:#e2e8f0;width:120px" onclick="this.type=this.type==='password'?'text':'password'"></td><td>${escHtml(p.auth || '-')}</td></tr>`).join('') +
                '</tbody></table>';
        });
    });
}

// ============================================================
// SENSING VIEW (CSI + RSSI)
// ============================================================
let sensingInitialized = false;
let sensingCanvas, sensingCtx;

function renderSensingView() {
    if (currentView !== 'sensing') return;
    const container = document.getElementById('view-sensing');

    // Initial render — build the layout
    if (!sensingInitialized) {
        sensingInitialized = true;
        container.innerHTML = `
            <div class="sensing-layout">
                <div class="sensing-top">
                    <div class="sensing-controls">
                        <button class="btn btn-primary" id="btn-sensing-start" onclick="startSensing()">Start Sensing</button>
                        <button class="btn" onclick="stopSensing()">Stop</button>
                        <button class="btn" onclick="calibrateBaseline()">Calibrate Baseline</button>
                        <button class="btn" onclick="promptCalibrateRoom()">Mark Room</button>
                        <span id="sensing-connection" class="status-badge">Disconnected</span>
                    </div>
                    <div class="sensing-indicators">
                        <div class="indicator-card">
                            <div class="indicator-label">MOVEMENT</div>
                            <div id="movement-circle" class="movement-circle"></div>
                            <div id="movement-score-text" class="indicator-value">0</div>
                        </div>
                        <div class="indicator-card">
                            <div class="indicator-label">PRESENCE</div>
                            <div id="presence-indicator" class="indicator-value" style="color:#94a3b8">--</div>
                        </div>
                        <div class="indicator-card">
                            <div class="indicator-label">BREATHING</div>
                            <div id="breathing-indicator" class="indicator-value" style="color:#94a3b8">--</div>
                        </div>
                        <div class="indicator-card">
                            <div class="indicator-label">ZONE</div>
                            <div id="zone-indicator" class="indicator-value" style="color:#94a3b8">--</div>
                        </div>
                        <div class="indicator-card">
                            <div class="indicator-label">CONFIDENCE</div>
                            <div id="confidence-indicator" class="indicator-value" style="color:#94a3b8">0%</div>
                        </div>
                    </div>
                </div>
                <div class="sensing-charts">
                    <div class="chart-panel">
                        <div class="chart-title">CSI Amplitude (Subcarriers)</div>
                        <canvas id="csi-waveform" height="150"></canvas>
                    </div>
                    <div class="chart-panel">
                        <div class="chart-title">Movement Score Over Time</div>
                        <canvas id="movement-chart" height="150"></canvas>
                    </div>
                    <div class="chart-panel">
                        <div class="chart-title">RSSI History</div>
                        <canvas id="rssi-chart" height="150"></canvas>
                    </div>
                </div>
                <div class="sensing-info" id="sensing-info">
                    <p style="color:#94a3b8;padding:12px">Connect an ESP32 with CSI firmware or plug in a WiFi adapter, then click <b>Start Sensing</b>.</p>
                    <p style="color:#64748b;padding:0 12px;font-size:12px">See <code>esp32/README.md</code> for ESP32 flashing instructions.</p>
                </div>
            </div>`;
        // Init canvases after DOM is ready
        requestAnimationFrame(() => {
            const wf = document.getElementById('csi-waveform');
            if (wf) { wf.width = wf.parentElement.clientWidth - 20; }
            const mc = document.getElementById('movement-chart');
            if (mc) { mc.width = mc.parentElement.clientWidth - 20; }
            const rc = document.getElementById('rssi-chart');
            if (rc) { rc.width = rc.parentElement.clientWidth - 20; }
        });
    }

    // Update with live data
    if (!sensingData) return;
    const csi = sensingData.csi || {};
    const rssi = sensingData.rssi || {};
    const signal = sensingData.signal || {};

    // Connection status
    const connEl = document.getElementById('sensing-connection');
    if (csi.connected) { connEl.textContent = `ESP32: ${csi.port} @ ${csi.data_rate} fps`; connEl.className = 'status-badge live'; }
    else if (rssi.monitoring) { connEl.textContent = `WiFi: ${rssi.adapter_name || 'Active'}`; connEl.className = 'status-badge live'; }
    else { connEl.textContent = 'Disconnected'; connEl.className = 'status-badge error'; }

    // Movement circle
    const score = csi.movement_score || 0;
    const circleEl = document.getElementById('movement-circle');
    const color = score > 50 ? '#ef4444' : score > 15 ? '#eab308' : '#22c55e';
    circleEl.style.background = color;
    circleEl.style.boxShadow = `0 0 ${Math.min(30, score)}px ${color}`;
    document.getElementById('movement-score-text').textContent = Math.round(score);

    // Presence
    const presEl = document.getElementById('presence-indicator');
    if (csi.presence_detected) { presEl.textContent = 'DETECTED'; presEl.style.color = '#22c55e'; }
    else { presEl.textContent = 'Empty'; presEl.style.color = '#94a3b8'; }

    // Breathing
    const breathEl = document.getElementById('breathing-indicator');
    if (csi.breathing_detected) { breathEl.textContent = csi.breathing_rate + ' BPM'; breathEl.style.color = '#22d3ee'; }
    else { breathEl.textContent = '--'; breathEl.style.color = '#94a3b8'; }

    // Zone
    const zoneEl = document.getElementById('zone-indicator');
    if (signal.estimated_zone) { zoneEl.textContent = signal.estimated_zone; zoneEl.style.color = '#a855f7'; }
    else { zoneEl.textContent = '--'; zoneEl.style.color = '#94a3b8'; }

    // Confidence
    const confEl = document.getElementById('confidence-indicator');
    const conf = signal.presence_confidence || 0;
    confEl.textContent = Math.round(conf) + '%';
    confEl.style.color = conf > 70 ? '#22c55e' : conf > 30 ? '#eab308' : '#94a3b8';

    // Draw CSI waveform
    drawCSIWaveform(csi.current_amplitudes || []);
    // Draw movement history
    drawMovementChart(csi.movement_history || []);
    // Draw RSSI history
    drawRSSIChart(rssi.rssi_history || []);
}

function drawCSIWaveform(amplitudes) {
    const canvas = document.getElementById('csi-waveform');
    if (!canvas || amplitudes.length === 0) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    ctx.fillStyle = '#0a0e17'; ctx.fillRect(0, 0, w, h);

    const max = Math.max(...amplitudes, 1);
    const barW = w / amplitudes.length;

    amplitudes.forEach((amp, i) => {
        const barH = (amp / max) * (h - 10);
        const hue = 180 - (amp / max) * 120; // cyan to yellow
        ctx.fillStyle = `hsl(${hue}, 80%, 50%)`;
        ctx.fillRect(i * barW, h - barH, barW - 1, barH);
    });

    ctx.font = '10px Segoe UI'; ctx.fillStyle = '#64748b'; ctx.textAlign = 'left';
    ctx.fillText(`${amplitudes.length} subcarriers`, 5, 12);
}

function drawMovementChart(history) {
    const canvas = document.getElementById('movement-chart');
    if (!canvas || history.length === 0) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    ctx.fillStyle = '#0a0e17'; ctx.fillRect(0, 0, w, h);

    // Threshold line
    ctx.strokeStyle = '#334155'; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
    const threshY = h - (15 / 100) * (h - 10);
    ctx.beginPath(); ctx.moveTo(0, threshY); ctx.lineTo(w, threshY); ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = '9px Segoe UI'; ctx.fillStyle = '#64748b'; ctx.textAlign = 'right';
    ctx.fillText('threshold', w - 5, threshY - 3);

    // Score line
    ctx.beginPath();
    ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 2;
    history.forEach((val, i) => {
        const x = (i / (history.length - 1 || 1)) * w;
        const y = h - (Math.min(val, 100) / 100) * (h - 10);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Fill under curve
    const lastX = w, lastY = h - (Math.min(history[history.length - 1], 100) / 100) * (h - 10);
    ctx.lineTo(lastX, h); ctx.lineTo(0, h); ctx.closePath();
    ctx.fillStyle = 'rgba(34, 211, 238, 0.1)'; ctx.fill();
}

function drawRSSIChart(history) {
    const canvas = document.getElementById('rssi-chart');
    if (!canvas || history.length === 0) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    ctx.fillStyle = '#0a0e17'; ctx.fillRect(0, 0, w, h);

    const rssiValues = history.map(h => h.rssi);
    const min = Math.min(...rssiValues, -90);
    const max = Math.max(...rssiValues, -30);
    const range = max - min || 1;

    ctx.beginPath();
    ctx.strokeStyle = '#a855f7'; ctx.lineWidth = 2;
    rssiValues.forEach((val, i) => {
        const x = (i / (rssiValues.length - 1 || 1)) * w;
        const y = h - ((val - min) / range) * (h - 10);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.font = '10px Segoe UI'; ctx.fillStyle = '#64748b'; ctx.textAlign = 'left';
    ctx.fillText(`${Math.round(rssiValues[rssiValues.length - 1])} dBm`, 5, 12);
}

function startSensing() {
    fetch('/api/sensing/start', { method: 'POST' }).then(r => r.json()).then(data => {
        if (data.ok) {
            showToast('Sensing started' + (data.csi ? ' (ESP32 CSI)' : '') + (data.rssi ? ' (WiFi RSSI)' : ''), 'info');
        } else {
            showToast(data.message || 'Failed to start sensing', 'warn');
        }
    });
}

function stopSensing() {
    fetch('/api/sensing/stop', { method: 'POST' }).then(() => showToast('Sensing stopped', 'info'));
}

function calibrateBaseline() {
    showToast('Calibrating baseline — ensure room is empty for 10 seconds...', 'warn', 10000);
    fetch('/api/sensing/calibrate/baseline', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ duration: 10 })
    });
}

function promptCalibrateRoom() {
    const rooms = (floorPlan && floorPlan.rooms) ? floorPlan.rooms.map(r => r.name).join(', ') : '';
    const room = prompt('Enter room name to mark current signal:\n\nExisting rooms: ' + (rooms || 'None'));
    if (!room) return;
    fetch('/api/sensing/calibrate/mark', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ room })
    }).then(r => r.json()).then(data => {
        if (data.ok) showToast('Room "' + room + '" calibrated!', 'info');
        else showToast('Calibration failed — ensure sensor is running', 'warn');
    });
}

// ============================================================
// SCAN PROGRESS
// ============================================================
function triggerScan() {
    document.getElementById('btn-scan').textContent = 'Scanning...';
    showScanProgress();
    fetch('/api/scan/trigger', { method: 'POST' }).then(r => r.json())
    .then(() => { document.getElementById('btn-scan').textContent = 'Scan Now'; hideScanProgress(); })
    .catch(() => { document.getElementById('btn-scan').textContent = 'Scan Now'; hideScanProgress(); });
}

function showScanProgress() {
    const el = document.getElementById('scan-progress');
    el.classList.remove('hidden');
    el.querySelector('.scan-bar').style.width = '0%';
    requestAnimationFrame(() => el.querySelector('.scan-bar').style.width = '90%');
}

function hideScanProgress() {
    const el = document.getElementById('scan-progress');
    const bar = el.querySelector('.scan-bar');
    bar.style.width = '100%';
    setTimeout(() => { el.classList.add('hidden'); bar.style.width = '0%'; }, 500);
}

// ============================================================
// HELPERS
// ============================================================
function escHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}

// ============================================================
// ANIMATION LOOP
// ============================================================
function animate() {
    if (currentView === 'floorplan' && floorPlan && floorPlan.device_positions) {
        const hasPositioned = devices.some(d => d.online && floorPlan.device_positions[d.mac]);
        if (hasPositioned) renderCanvas();
    }
    requestAnimationFrame(animate);
}

// ============================================================
// INIT
// ============================================================
window.addEventListener('DOMContentLoaded', () => {
    initCanvas();
    connectWS();
    animate();

    fetch('/api/floor_plan').then(r => r.json()).then(fp => {
        floorPlan = fp;
        if (fp.background_image) {
            const img = new Image();
            img.onload = () => { backgroundImage = img; renderCanvas(); };
            img.src = fp.background_image;
        }
        renderCanvas();
    });

    // Load scan interval from config
    fetch('/api/config').then(r => r.json()).then(cfg => {
        if (cfg.scan_interval) document.getElementById('scan-interval').value = cfg.scan_interval;
    });
});

// Handle resize for all views
window.addEventListener('resize', () => {
    resizeCanvas();
    if (currentView === 'arena') resizeArenaCanvas();
    if (currentView === 'topology3d' && threeRenderer) {
        const c = document.getElementById('view-topology3d');
        threeRenderer.setSize(c.clientWidth, c.clientHeight);
        threeCamera.aspect = c.clientWidth / c.clientHeight;
        threeCamera.updateProjectionMatrix();
    }
    if (currentView === 'hilbert') { hilbertCanvas = null; renderHilbertView(); }
    if (currentView === 'latent') { latentCanvas = null; renderLatentSpace(); }
});
