/* ============================================================
   EcoUtmach · Landing + monitor en vivo
   Consume la API Spring Boot por REST y SSE.
   ============================================================ */

(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const FILL_LABEL = { DISPONIBLE: 'Disponible', MEDIO: 'Medio', LLENO: 'Lleno' };
  const ODOR_LABEL = { FRESCO: 'Fresco', MODERADO: 'Moderado', ALERTA: 'Alerta de mal olor' };
  const ODOR_SHORT = { FRESCO: 'FRESCO', MODERADO: 'MODERADO', ALERTA: 'ALERTA' };
  const LEVEL_LABEL = { CRITICAL: 'CRÍTICO', WARNING: 'AVISO', INFO: 'INFO' };
  const MAX_CHART_POINTS = 60;

  const defaultConfig = {
    historySize: 120,
    offlineAfterSeconds: 15,
    binDepthCm: 40,
    proximityThresholdCm: 20,
    fillMediumPercent: 60,
    fillFullPercent: 90,
    odorModerate: 300,
    odorAlert: 600,
    odorMax: 1023
  };

  const state = {
    config: { ...defaultConfig },
    latest: null,
    history: [],
    lastReceivedAt: 0,
    sse: null,
    sseOpen: false,
    pollTimer: null,
    autoSimTimer: null,
    autoSimActive: false,
    autoSimBusy: false,
    toastTimer: null,
    chartRaf: 0
  };

  const els = {};

  function cacheElements() {
    const ids = [
      'deviceStatus', 'deviceStatusText', 'deviceIdChip', 'deviceIdText', 'sourceChip',
      'transportChip', 'transportText', 'lastUpdate', 'streamInfo',
      'proximityCard', 'proximityValue', 'proximityTag', 'proximityHint',
      'lidCard', 'lidTag', 'lidDemo', 'lidState', 'lidAngle',
      'lidReadoutState', 'lidReadoutAngle', 'lidReadoutDistance', 'lidHint',
      'fillCard', 'fillValue', 'fillStatus', 'fillBar', 'fillMeter', 'fillDistance',
      'tickMedium', 'tickFull', 'odorCard', 'odorValue', 'odorStatus', 'odorBar',
      'odorMeter', 'odorMaxLabel', 'odorHint', 'odorTickModerate', 'odorTickAlert',
      'buzzerCard', 'buzzerTag', 'buzzerOrb', 'buzzerState', 'buzzerReason',
      'alertsList', 'alertsCount', 'chartCanvas', 'chartSamples',
      'oledTag', 'oledDevice', 'oledMessage', 'oledFill', 'oledOdor', 'oledBuzzer', 'oledLid',
      'oledConn', 'oledLiveDot', 'oledSyncCaption',
      'offlineAfterLabel', 'simProximity', 'simProximityOut', 'simProximityState',
      'simFill', 'simFillOut', 'simFillState', 'simOdor', 'simOdorOut', 'simOdorState',
      'simBuzzer', 'simBuzzerOut', 'simBuzzerLabel', 'simOled', 'simOledCount',
      'btnSendSim', 'btnAutoSim', 'btnFullScenario', 'btnOkScenario', 'simNote',
      'contactForm', 'contactSuccess', 'contactName', 'contactEmail', 'contactMessage',
      'toast', 'year', 'siteHeader', 'chartCard'
    ];
    ids.forEach((id) => {
      els[id] = document.getElementById(id);
    });
  }

  /* ---------- Utilidades ---------- */

  const numberFmt1 = new Intl.NumberFormat('es', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1
  });

  const fmt1 = (value) => numberFmt1.format(Number(value) || 0);

  function formatTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleTimeString('es', { hour12: false });
  }

  function formatAge(ms) {
    const seconds = Math.max(0, Math.round(ms / 1000));
    if (seconds < 1) return '< 1 s';
    if (seconds < 60) return `${seconds} s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    return `${hours} h`;
  }

  function iconSvg(href, className = 'icon') {
    return `<svg class="${className}" aria-hidden="true"><use href="${href}"/></svg>`;
  }

  function setTag(el, text, tone) {
    if (!el) return;
    el.textContent = text;
    el.classList.remove('ok', 'warn', 'danger');
    if (tone) el.classList.add(tone);
  }

  function setCardState(el, tone) {
    if (!el) return;
    el.classList.remove('is-warning', 'is-alert');
    if (tone === 'warning') el.classList.add('is-warning');
    if (tone === 'alert') el.classList.add('is-alert');
  }

  function showToast(message, isError = false) {
    const el = els.toast;
    if (!el) return;
    el.textContent = message;
    el.classList.toggle('error', isError);
    el.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.classList.remove('show'), 3600);
  }

  async function getJSON(url) {
    const response = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store' });
    if (response.status === 204) return null;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  async function postTelemetry(payload) {
    const response = await fetch('/api/smart-bin/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!response.ok) {
      let message = `No se pudo enviar la telemetría (HTTP ${response.status})`;
      try {
        const data = await response.json();
        if (data && data.message) message = data.message;
        if (data && data.details) {
          const first = Object.values(data.details)[0];
          if (first) message += ` ${first}`;
        }
      } catch (_) { /* respuesta no JSON */ }
      throw new Error(message);
    }
    return response.json();
  }

  /* ---------- Configuración ---------- */

  function applyConfig() {
    const cfg = state.config;

    if (els.offlineAfterLabel) els.offlineAfterLabel.textContent = `${cfg.offlineAfterSeconds} s`;
    if (els.odorMaxLabel) els.odorMaxLabel.textContent = String(cfg.odorMax);

    if (els.tickMedium) {
      els.tickMedium.style.left = `${cfg.fillMediumPercent}%`;
      els.tickMedium.querySelector('b').textContent = `${cfg.fillMediumPercent}%`;
    }
    if (els.tickFull) {
      els.tickFull.style.left = `${cfg.fillFullPercent}%`;
      els.tickFull.querySelector('b').textContent = `${cfg.fillFullPercent}%`;
    }
    if (els.odorTickModerate) {
      els.odorTickModerate.style.left = `${(cfg.odorModerate / cfg.odorMax) * 100}%`;
      els.odorTickModerate.querySelector('b').textContent = String(cfg.odorModerate);
    }
    if (els.odorTickAlert) {
      els.odorTickAlert.style.left = `${(cfg.odorAlert / cfg.odorMax) * 100}%`;
      els.odorTickAlert.querySelector('b').textContent = String(cfg.odorAlert);
    }

    const rule = document.querySelector('.alerts-rule');
    if (rule) {
      rule.textContent = `${cfg.fillMediumPercent}% medio · ${cfg.fillFullPercent}% lleno · ${cfg.odorAlert} olor`;
    }
  }

  /* ---------- Monitor en vivo ---------- */

  function initLiveMonitor() {
    tickStatus();
    loadInitialData();
    connectSSE();
    // Respaldo por sondeo: algunos proxies (Cloudflare, túneles) retienen SSE.
    startPolling();
    window.addEventListener('resize', () => {
      cancelAnimationFrame(state.chartRaf);
      state.chartRaf = requestAnimationFrame(drawChart);
    });
    setInterval(tickStatus, 1000);
  }

  async function loadInitialData() {
    try {
      const cfg = await getJSON('/api/smart-bin/config');
      if (cfg) {
        state.config = { ...state.config, ...cfg };
        applyConfig();
        updateSimPreview();
      }
    } catch (error) {
      console.warn('No se pudo cargar la configuración, usando valores por defecto.', error);
      applyConfig();
    }

    try {
      const history = await getJSON('/api/smart-bin/history?limit=60');
      if (Array.isArray(history) && history.length) {
        state.history = history.slice(-MAX_CHART_POINTS);
        const last = state.history[state.history.length - 1];
        state.latest = last;
        noteSnapshotTime(last);
        renderAll(last);
        drawChart();
      }
    } catch (error) {
      console.warn('No se pudo cargar el historial inicial.', error);
    }

    try {
      const latest = await getJSON('/api/smart-bin/latest');
      if (latest) {
        const last = state.history[state.history.length - 1];
        if (!last || last.receivedAt !== latest.receivedAt) {
          state.history.push(latest);
          trimHistory();
          drawChart();
        }
        state.latest = latest;
        noteSnapshotTime(latest);
        renderAll(latest);
      }
    } catch (error) {
      console.warn('No se pudo cargar la última lectura.', error);
    }

    updateChartMeta();
    drawChart();
    tickStatus();
  }

  function noteSnapshotTime(snapshot) {
    const parsed = Date.parse(snapshot && snapshot.receivedAt);
    state.lastReceivedAt = Number.isFinite(parsed) ? Math.min(Date.now(), parsed) : Date.now();
  }

  function handleSnapshot(snapshot) {
    if (!snapshot) return;

    const last = state.history[state.history.length - 1];
    if (last && Date.parse(snapshot.receivedAt) < Date.parse(last.receivedAt)) return;
    const isNew = !last || last.receivedAt !== snapshot.receivedAt;

    state.latest = snapshot;
    noteSnapshotTime(snapshot);

    if (isNew) {
      state.history.push(snapshot);
      trimHistory();
      drawChart();
      updateChartMeta();
    }

    renderAll(snapshot);
    tickStatus();
  }

  function trimHistory() {
    while (state.history.length > MAX_CHART_POINTS) state.history.shift();
  }

  function connectSSE() {
    if (!('EventSource' in window)) {
      setTransport('Polling de respaldo', false);
      startPolling();
      return;
    }

    try {
      setTransport('Conectando…', false);
      const source = new EventSource('/api/smart-bin/events');
      state.sse = source;

      source.onopen = () => {
        state.sseOpen = true;
        setTransport('SSE · en vivo', true);
      };

      source.addEventListener('connected', () => {
        state.sseOpen = true;
        setTransport('SSE · en vivo', true);
      });

      source.addEventListener('telemetry', (event) => {
        try {
          handleSnapshot(JSON.parse(event.data));
        } catch (error) {
          console.error('Telemetría SSE inválida', error);
        }
      });

      source.addEventListener('offline', () => tickStatus());

      source.onerror = () => {
        state.sseOpen = false;
        setTransport('Reconectando · polling', false);
        startPolling();
      };
    } catch (error) {
      console.error('No se pudo abrir SSE', error);
      setTransport('Polling de respaldo', false);
      startPolling();
    }
  }

  function setTransport(text, live) {
    if (els.transportText) els.transportText.textContent = text;
    if (els.transportChip) els.transportChip.classList.toggle('is-live', live);
    if (els.streamInfo) {
      els.streamInfo.textContent = live
        ? 'Sincronización SSE activa, sin recargar la página'
        : 'Reconectando el canal en tiempo real…';
    }
  }

  function startPolling() {
    if (state.pollTimer) return;
    state.pollTimer = setInterval(async () => {
      try {
        const latest = await getJSON('/api/smart-bin/latest');
        if (latest) handleSnapshot(latest);
      } catch (_) { /* se reintenta en el siguiente ciclo */ }
    }, 5000);
  }

  function tickStatus() {
    const now = Date.now();
    const cfg = state.config;

    if (!state.latest) {
      setDeviceStatus('waiting', 'Esperando ESP32');
      if (els.lastUpdate) els.lastUpdate.textContent = 'Sin lecturas recibidas · valores en cero';
      setLidVisual(false, 'SIN DATOS', '0°', '0 cm');
      if (els.lidHint) {
        els.lidHint.textContent = 'ESP32 no conectado: los valores están en cero. Al recibir la primera lectura, la tapa y los sensores se actualizan solos.';
      }
      updateOledConnection(false, false);
      return;
    }

    const age = Math.max(0, now - state.lastReceivedAt);
    const offline = age > cfg.offlineAfterSeconds * 1000;
    setDeviceStatus(offline ? 'offline' : 'online', offline ? 'Desconectado' : 'En línea');
    if (offline) {
      setLidVisual(false, 'SIN SEÑAL', '—', '— cm', 'danger');
      if (els.lidHint) {
        els.lidHint.textContent = 'El ESP32 dejó de enviar datos: no se puede confirmar el estado de la tapa. Revisa Wi-Fi y la alimentación del servo.';
      }
    }

    if (els.lastUpdate) {
      const ageText = formatAge(age);
      const time = formatTime(state.latest.receivedAt);
      els.lastUpdate.textContent = offline
        ? `Última lectura hace ${ageText} · ${time}`
        : `Actualizado hace ${ageText} · ${time}`;
    }

    updateOledConnection(!offline, Boolean(state.latest));
  }

  function setDeviceStatus(mode, text) {
    if (!els.deviceStatus) return;
    els.deviceStatus.classList.remove('online', 'offline', 'waiting');
    els.deviceStatus.classList.add(mode);
    if (els.deviceStatusText) els.deviceStatusText.textContent = text;
  }

  function updateOledConnection(online, hasData) {
    if (els.oledLiveDot) els.oledLiveDot.classList.toggle('on', online);
    if (els.oledConn) {
      els.oledConn.textContent = !hasData ? 'SIN ENLACE' : online ? 'WI-FI OK' : 'SIN ENLACE';
    }
    const wifi = els.oledConn ? els.oledConn.closest('.oled-wifi') : null;
    if (wifi) wifi.classList.toggle('connected', online);

    if (els.oledTag) {
      if (!hasData) {
        setTag(els.oledTag, 'SIN DATOS', null);
      } else if (!online) {
        setTag(els.oledTag, 'OFFLINE', 'danger');
      } else if (state.latest && state.latest.source === 'SIMULATOR') {
        setTag(els.oledTag, 'SIMULADO', 'warn');
      } else {
        setTag(els.oledTag, 'EN VIVO', 'ok');
      }
    }
  }

  function renderAll(snapshot) {
    renderProximity(snapshot);
    renderFill(snapshot);
    renderOdor(snapshot);
    renderBuzzer(snapshot);
    renderAlerts(snapshot);
    renderOled(snapshot);
    renderMeta(snapshot);
  }

  function renderMeta(snapshot) {
    if (els.deviceIdText) els.deviceIdText.textContent = snapshot.deviceId || 'tacho-01';
    if (els.sourceChip) els.sourceChip.hidden = snapshot.source !== 'SIMULATOR';
    if (els.oledSyncCaption) {
      els.oledSyncCaption.textContent = `Sincronizado ${formatTime(snapshot.receivedAt)}`;
    }
  }

  function isLidOpen(snapshot) {
    if (typeof snapshot.lidOpen === 'boolean') return snapshot.lidOpen;
    return snapshot.proximityStatus === 'PRESENCIA';
  }

  function setLidVisual(open, label, angle, distance, tone) {
    const stateLabel = label || (open ? 'ABIERTA' : 'CERRADA');
    const angleLabel = angle || (open ? '95°' : '0°');
    if (els.lidDemo) els.lidDemo.classList.toggle('open', Boolean(open));
    if (els.lidCard) els.lidCard.classList.toggle('open', Boolean(open));
    if (els.lidState) els.lidState.textContent = stateLabel;
    if (els.lidAngle) els.lidAngle.textContent = angleLabel;
    if (els.lidReadoutState) els.lidReadoutState.textContent = stateLabel;
    if (els.lidReadoutAngle) els.lidReadoutAngle.textContent = angleLabel;
    if (els.lidReadoutDistance) els.lidReadoutDistance.textContent = distance || '— cm';
    setTag(els.lidTag, stateLabel, tone ?? (open ? 'ok' : null));
  }

  function renderProximity(snapshot) {
    const active = snapshot.proximityStatus === 'PRESENCIA';
    const lidOpen = isLidOpen(snapshot);
    const distance = `${fmt1(snapshot.proximityCm)} cm`;
    if (els.proximityValue) els.proximityValue.textContent = fmt1(snapshot.proximityCm);
    setTag(els.proximityTag, active ? 'PRESENCIA' : 'LIBRE', active ? 'ok' : null);
    if (els.proximityHint) {
      if (lidOpen) {
        els.proximityHint.textContent = `Tapa abierta por el servomotor · persona a ${distance}`;
      } else if (active) {
        els.proximityHint.textContent = 'Presencia detectada, pero la tapa sigue cerrada · revisa el servomotor';
      } else {
        els.proximityHint.textContent = 'Sin presencia cerca del tacho · tapa cerrada';
      }
    }
    if (els.lidHint) {
      if (lidOpen && active) {
        els.lidHint.textContent = `Persona detectada a ${distance}. El servomotor mantiene la tapa abierta mientras siga cerca.`;
      } else if (lidOpen) {
        els.lidHint.textContent = 'La tapa está abierta, pero no hay presencia cerca: el controlador la cerrará al cumplirse el tiempo de espera.';
      } else if (active) {
        els.lidHint.textContent = `Hay una persona a ${distance}, pero la tapa sigue cerrada. Revisa el pin de señal del servo y su alimentación.`;
      } else {
        els.lidHint.textContent = 'Sin presencia cerca: la tapa permanece cerrada. Al detectar a alguien a menos de 50 cm, el servo la abre y se cierra sola al alejarse.';
      }
    }
    setLidVisual(lidOpen, null, null, distance, active && !lidOpen ? 'warn' : null);
    if (els.proximityCard) els.proximityCard.classList.toggle('active', active);
  }

  function renderFill(snapshot) {
    const status = snapshot.fillStatus || 'DISPONIBLE';
    const tone = status === 'LLENO' ? 'danger' : status === 'MEDIO' ? 'warn' : 'ok';
    const cardTone = status === 'LLENO' ? 'alert' : status === 'MEDIO' ? 'warning' : null;

    if (els.fillValue) els.fillValue.textContent = String(snapshot.fillPercentage ?? '--');
    setTag(els.fillStatus, FILL_LABEL[status] || status, tone);
    setCardState(els.fillCard, cardTone);

    if (els.fillBar) els.fillBar.style.width = `${Math.max(0, Math.min(100, snapshot.fillPercentage))}%`;
    if (els.fillMeter) {
      els.fillMeter.classList.remove('warn', 'danger');
      if (status === 'LLENO') els.fillMeter.classList.add('danger');
      else if (status === 'MEDIO') els.fillMeter.classList.add('warn');
      els.fillMeter.setAttribute('aria-valuenow', String(snapshot.fillPercentage));
    }
    if (els.fillDistance) {
      els.fillDistance.textContent =
        `Distancia al contenido: ${fmt1(snapshot.fillDistanceCm)} cm · fondo a ${fmt1(state.config.binDepthCm)} cm`;
    }
  }

  function renderOdor(snapshot) {
    const status = snapshot.odorStatus || 'FRESCO';
    const tone = status === 'ALERTA' ? 'danger' : status === 'MODERADO' ? 'warn' : 'ok';
    const cardTone = status === 'ALERTA' ? 'alert' : status === 'MODERADO' ? 'warning' : null;

    if (els.odorValue) els.odorValue.textContent = String(snapshot.odorValue ?? '--');
    setTag(els.odorStatus, ODOR_LABEL[status] || status, tone);
    setCardState(els.odorCard, cardTone);

    const percent = (Number(snapshot.odorValue) / state.config.odorMax) * 100;
    if (els.odorBar) els.odorBar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
    if (els.odorMeter) {
      els.odorMeter.classList.remove('warn', 'danger');
      if (status === 'ALERTA') els.odorMeter.classList.add('danger');
      else if (status === 'MODERADO') els.odorMeter.classList.add('warn');
      els.odorMeter.setAttribute('aria-valuenow', String(snapshot.odorValue));
    }
    if (els.odorHint) {
      els.odorHint.textContent = status === 'ALERTA'
        ? 'Mal olor detectado · ventilar y programar limpieza'
        : status === 'MODERADO'
          ? 'Olores moderados · mantener vigilancia'
          : 'Calidad de aire fresca';
    }
  }

  function renderBuzzer(snapshot) {
    const active = Boolean(snapshot.buzzerActive);
    if (els.buzzerState) els.buzzerState.textContent = active ? 'ACTIVO' : 'APAGADO';
    if (els.buzzerReason) {
      els.buzzerReason.textContent = active
        ? (snapshot.buzzerReason || 'Sin motivo reportado')
        : 'Sin motivo de alarma';
    }

    const hasCritical = (snapshot.alerts || []).some((alert) => alert.level === 'CRITICAL');
    setTag(els.buzzerTag, active ? 'ACTIVO' : 'APAGADO', active ? (hasCritical ? 'danger' : 'warn') : null);
    if (els.buzzerCard) els.buzzerCard.classList.toggle('active', active);
  }

  function renderAlerts(snapshot) {
    const alerts = Array.isArray(snapshot.alerts) ? snapshot.alerts : [];
    const list = els.alertsList;
    if (!list) return;

    list.textContent = '';

    if (els.alertsCount) {
      els.alertsCount.textContent = String(alerts.length);
      const hasCritical = alerts.some((alert) => alert.level === 'CRITICAL');
      const hasWarning = alerts.some((alert) => alert.level === 'WARNING');
      els.alertsCount.classList.toggle('has-critical', hasCritical);
      els.alertsCount.classList.toggle('has-warning', !hasCritical && hasWarning);
    }

    if (!alerts.length) {
      const li = document.createElement('li');
      li.className = 'alert-empty';
      li.innerHTML = `<span class="alert-icon ok">${iconSvg('#i-shield')}</span><span>Todo en orden: sin alertas activas.</span>`;
      list.appendChild(li);
      return;
    }

    const order = { CRITICAL: 0, WARNING: 1, INFO: 2 };
    [...alerts]
      .sort((a, b) => (order[a.level] ?? 3) - (order[b.level] ?? 3))
      .forEach((alert) => {
        const tone = alert.level === 'CRITICAL' ? 'critical' : alert.level === 'WARNING' ? 'warning' : 'info';
        const li = document.createElement('li');
        li.className = `alert-item ${tone}`;
        li.innerHTML =
          `<span class="alert-icon ${tone}">${iconSvg(tone === 'info' ? '#i-spark' : '#i-alert')}</span>` +
          `<div class="alert-text"><span class="alert-level">${LEVEL_LABEL[alert.level] || 'INFO'}</span>` +
          `<span class="alert-msg"></span></div>`;
        li.querySelector('.alert-msg').textContent = alert.message || '';
        list.appendChild(li);
      });
  }

  function renderOled(snapshot) {
    if (els.oledDevice) els.oledDevice.textContent = snapshot.deviceId || 'tacho-01';
    if (els.oledMessage) els.oledMessage.textContent = String(snapshot.oledMessage || 'SIN MENSAJE').toUpperCase();
    if (els.oledFill) els.oledFill.textContent = `${snapshot.fillPercentage ?? '--'}%`;
    if (els.oledOdor) els.oledOdor.textContent = ODOR_SHORT[snapshot.odorStatus] || '—';
    if (els.oledBuzzer) els.oledBuzzer.textContent = snapshot.buzzerActive ? 'ON' : 'OFF';
    if (els.oledLid) els.oledLid.textContent = isLidOpen(snapshot) ? 'ABIERTA' : 'CERRADA';
  }

  /* ---------- Gráfica ---------- */

  function updateChartMeta() {
    if (!els.chartSamples) return;
    const count = state.history.length;
    els.chartSamples.textContent = count === 1 ? '1 muestra' : `${count} muestras`;
  }

  function drawChart() {
    const canvas = els.chartCanvas;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const width = Math.floor(rect.width);
    const height = Math.floor(rect.height);
    if (width < 10 || height < 10) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const pad = { top: 14, right: 14, bottom: 24, left: 32 };
    const plotW = Math.max(1, width - pad.left - pad.right);
    const plotH = Math.max(1, height - pad.top - pad.bottom);

    const styles = getComputedStyle(document.documentElement);
    const blue = styles.getPropertyValue('--blue').trim() || '#4da3ff';
    const amber = styles.getPropertyValue('--amber').trim() || '#fbbf54';
    const muted = styles.getPropertyValue('--muted').trim() || '#8b9bb6';

    ctx.font = '9px ui-monospace, Consolas, monospace';
    ctx.textBaseline = 'middle';

    // Rejilla horizontal y etiquetas 0/50/100
    [0, 25, 50, 75, 100].forEach((value) => {
      const y = pad.top + (1 - value / 100) * plotH;
      ctx.beginPath();
      ctx.strokeStyle = value === 0 || value === 100 ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.055)';
      ctx.lineWidth = 1;
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();

      if (value % 50 === 0) {
        ctx.fillStyle = muted;
        ctx.textAlign = 'right';
        ctx.fillText(`${value}`, pad.left - 8, y);
      }
    });

    const data = state.history;
    if (!data.length) {
      ctx.fillStyle = muted;
      ctx.textAlign = 'center';
      ctx.font = '11px "Segoe UI", sans-serif';
      ctx.fillText('Esperando telemetría para dibujar el historial…', width / 2, height / 2);
      ctx.font = '9px ui-monospace, Consolas, monospace';
      return;
    }

    const times = data.map((item) => {
      const t = Date.parse(item.receivedAt);
      return Number.isFinite(t) ? t : 0;
    });
    const tMin = times[0];
    const tMax = times[times.length - 1];
    const span = tMax - tMin;

    const xAt = (index) => {
      if (data.length === 1) return pad.left + plotW / 2;
      if (span > 0) return pad.left + ((times[index] - tMin) / span) * plotW;
      return pad.left + (index / (data.length - 1)) * plotW;
    };
    const yAt = (percent) => pad.top + (1 - Math.max(0, Math.min(100, percent)) / 100) * plotH;

    const fillValues = data.map((item) => Number(item.fillPercentage) || 0);
    const odorValues = data.map((item) => ((Number(item.odorValue) || 0) / state.config.odorMax) * 100);

    // Área bajo la curva de llenado
    if (data.length > 1) {
      const gradient = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
      gradient.addColorStop(0, 'rgba(77, 163, 255, 0.20)');
      gradient.addColorStop(1, 'rgba(77, 163, 255, 0)');
      ctx.beginPath();
      ctx.moveTo(xAt(0), yAt(fillValues[0]));
      for (let i = 1; i < data.length; i += 1) ctx.lineTo(xAt(i), yAt(fillValues[i]));
      ctx.lineTo(xAt(data.length - 1), pad.top + plotH);
      ctx.lineTo(xAt(0), pad.top + plotH);
      ctx.closePath();
      ctx.fillStyle = gradient;
      ctx.fill();
    }

    drawSeries(ctx, data, xAt, yAt, fillValues, blue, true);
    drawSeries(ctx, data, xAt, yAt, odorValues, amber, false);

    // Etiquetas de tiempo (inicio / fin)
    ctx.fillStyle = muted;
    ctx.font = '9px ui-monospace, Consolas, monospace';
    ctx.textAlign = 'left';
    ctx.fillText(formatTime(data[0].receivedAt), pad.left, height - 9);
    if (data.length > 1) {
      ctx.textAlign = 'right';
      ctx.fillText(formatTime(data[data.length - 1].receivedAt), pad.left + plotW, height - 9);
    }
  }

  function drawSeries(ctx, data, xAt, yAt, values, color, withGlow) {
    if (data.length === 1) {
      const x = xAt(0);
      const y = yAt(values[0]);
      ctx.beginPath();
      ctx.fillStyle = color;
      if (withGlow) {
        ctx.shadowColor = color;
        ctx.shadowBlur = 10;
      }
      ctx.arc(x, y, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      return;
    }

    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = withGlow ? 2.2 : 1.6;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.globalAlpha = withGlow ? 1 : 0.85;
    for (let i = 0; i < data.length; i += 1) {
      const x = xAt(i);
      const y = yAt(values[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;

    const lastIndex = data.length - 1;
    const lastX = xAt(lastIndex);
    const lastY = yAt(values[lastIndex]);
    ctx.beginPath();
    ctx.fillStyle = color;
    if (withGlow) {
      ctx.shadowColor = color;
      ctx.shadowBlur = 10;
    }
    ctx.arc(lastX, lastY, withGlow ? 3.2 : 2.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
  }

  /* ---------- Simulador ---------- */

  function initSimulator() {
    if (!els.simProximity) return;
    [els.simProximity, els.simFill, els.simOdor].forEach((input) => {
      input.addEventListener('input', updateSimPreview);
    });
    els.simBuzzer?.addEventListener('change', updateSimPreview);
    els.simOled.addEventListener('input', updateSimPreview);
    els.btnSendSim.addEventListener('click', () => sendSimulation());
    els.btnAutoSim.addEventListener('click', toggleAutoSim);
    els.btnFullScenario.addEventListener('click', () => applyScenario('full'));
    els.btnOkScenario.addEventListener('click', () => applyScenario('ok'));
    updateSimPreview();
  }

  function simFillStatus(percent) {
    const cfg = state.config;
    if (percent >= cfg.fillFullPercent) return 'LLENO';
    if (percent >= cfg.fillMediumPercent) return 'MEDIO';
    return 'DISPONIBLE';
  }

  function simOdorStatus(value) {
    const cfg = state.config;
    if (value >= cfg.odorAlert) return 'ALERTA';
    if (value >= cfg.odorModerate) return 'MODERADO';
    return 'FRESCO';
  }

  function updateSimPreview() {
    if (!els.simProximity) return;
    const cfg = state.config;

    const proximity = Number(els.simProximity.value);
    const fill = Number(els.simFill.value);
    const odor = Number(els.simOdor.value);
    const buzzer = els.simBuzzer
      ? els.simBuzzer.checked
      : fill >= cfg.fillFullPercent || odor >= cfg.odorAlert;

    if (els.simProximityOut) els.simProximityOut.textContent = `${fmt1(proximity)} cm`;
    const proximityActive = proximity > 0 && proximity <= cfg.proximityThresholdCm;
    els.simProximityState.textContent = proximityActive
      ? 'Presencia · tapa abierta por servo'
      : 'Sin presencia · tapa cerrada';
    els.simProximityState.classList.toggle('warn', false);

    const distance = cfg.binDepthCm * (1 - fill / 100);
    const fillStatus = simFillStatus(fill);
    if (els.simFillOut) els.simFillOut.textContent = `${fill}%`;
    els.simFillState.textContent = `${FILL_LABEL[fillStatus]} · distancia ${fmt1(distance)} cm`;
    els.simFillState.classList.toggle('warn', fillStatus === 'MEDIO');
    els.simFillState.classList.toggle('danger', fillStatus === 'LLENO');

    const odorStatus = simOdorStatus(odor);
    if (els.simOdorOut) els.simOdorOut.textContent = String(odor);
    els.simOdorState.textContent = ODOR_LABEL[odorStatus];
    els.simOdorState.classList.toggle('warn', odorStatus === 'MODERADO');
    els.simOdorState.classList.toggle('danger', odorStatus === 'ALERTA');

    if (els.simBuzzerOut) els.simBuzzerOut.textContent = buzzer ? 'ACTIVO' : 'APAGADO';
    if (els.simBuzzerLabel) els.simBuzzerLabel.textContent = buzzer ? 'ACTIVO' : 'APAGADO';
    if (els.simOledCount) els.simOledCount.textContent = `${els.simOled.value.length}/64`;
  }

  function buildSimPayload() {
    const cfg = state.config;
    const proximity = Number(els.simProximity.value);
    const fill = Number(els.simFill.value);
    const odor = Number(els.simOdor.value);
    const distance = Math.round(cfg.binDepthCm * (1 - fill / 100) * 10) / 10;
    const oled = els.simOled.value.trim();

    return {
      deviceId: 'tacho-sim',
      proximityCm: proximity,
      fillDistanceCm: distance,
      fillPercentage: fill,
      odorValue: odor,
      lidOpen: proximity > 0 && proximity <= cfg.proximityThresholdCm,
      buzzerActive: els.simBuzzer
        ? els.simBuzzer.checked
        : fill >= cfg.fillFullPercent || odor >= cfg.odorAlert,
      oledMessage: oled || undefined,
      source: 'SIMULATOR'
    };
  }

  async function sendSimulation({ silent = false } = {}) {
    if (!els.btnSendSim) return;
    els.btnSendSim.disabled = true;
    try {
      const snapshot = await postTelemetry(buildSimPayload());
      handleSnapshot(snapshot);
      if (els.simNote) els.simNote.textContent = `Última simulación enviada a las ${formatTime(new Date().toISOString())}.`;
      if (!silent) showToast('Telemetría simulada enviada al monitor.');
      return snapshot;
    } catch (error) {
      showToast(error.message, true);
      if (state.autoSimActive) stopAutoSim();
      return null;
    } finally {
      els.btnSendSim.disabled = false;
    }
  }

  function applyScenario(kind) {
    if (!els.simProximity) return;
    if (kind === 'full') {
      els.simFill.value = '94';
      els.simOdor.value = '680';
      els.simProximity.value = '22';
      els.simOled.value = 'TACHO LLENO 94%';
    } else {
      els.simFill.value = '18';
      els.simOdor.value = '120';
      els.simProximity.value = '120';
      els.simOled.value = '';
    }
    updateSimPreview();
    sendSimulation();
  }

  function toggleAutoSim() {
    if (state.autoSimActive) stopAutoSim();
    else startAutoSim();
  }

  function startAutoSim() {
    if (state.autoSimActive) return;
    state.autoSimActive = true;
    els.btnAutoSim.setAttribute('aria-pressed', 'true');
    els.btnAutoSim.innerHTML = '<span class="auto-dot"></span> Detener auto';
    if (els.simNote) els.simNote.textContent = 'Simulación automática activa: se envían lecturas cada 2.5 s.';
    const step = async () => {
      if (!state.autoSimActive || state.autoSimBusy) return;
      state.autoSimBusy = true;
      advanceSimulation();
      await sendSimulation({ silent: true });
      state.autoSimBusy = false;
    };
    step();
    state.autoSimTimer = setInterval(step, 2500);
  }

  function stopAutoSim() {
    state.autoSimActive = false;
    clearInterval(state.autoSimTimer);
    state.autoSimTimer = null;
    if (els.btnAutoSim) {
      els.btnAutoSim.setAttribute('aria-pressed', 'false');
      els.btnAutoSim.innerHTML = '<span class="auto-dot"></span> Auto simular';
    }
    if (els.simNote) els.simNote.textContent = 'Las lecturas simuladas aparecen en el monitor marcadas como «Simulador».';
  }

  function advanceSimulation() {
    const cfg = state.config;
    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    const walk = (current, delta, min, max) => clamp(current + (Math.random() * delta * 2 - delta), min, max);

    let fill = Math.round(walk(Number(els.simFill.value), 9, 0, 100));
    if (Math.random() < 0.12) fill = clamp(fill + 18, 0, 100);

    let odor = Math.round(walk(Number(els.simOdor.value), 90, 0, cfg.odorMax));
    if (Math.random() < 0.1) odor = clamp(odor + 150, 0, cfg.odorMax);

    const presence = Math.random() < 0.35;
    const proximity = presence
      ? Math.round((8 + Math.random() * 30) * 10) / 10
      : Math.round((80 + Math.random() * 110) * 10) / 10;

    els.simFill.value = String(fill);
    els.simOdor.value = String(odor);
    els.simProximity.value = String(proximity);
    els.simOled.value = '';
    updateSimPreview();
  }

  /* ---------- Navegación, reveal, contacto ---------- */

  function initNav() {
    if (els.year) els.year.textContent = String(new Date().getFullYear());

    const onScroll = () => {
      if (els.siteHeader) els.siteHeader.classList.toggle('scrolled', window.scrollY > 10);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
  }

  function initReveal() {
    const items = $$('.reveal');
    if (!items.length) return;

    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion || !('IntersectionObserver' in window)) {
      items.forEach((item) => item.classList.add('in'));
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('in');
          observer.unobserve(entry.target);
        }
      });
    }, { rootMargin: '0px 0px -6% 0px', threshold: 0.06 });

    items.forEach((item) => observer.observe(item));
  }

  function initContact() {
    const form = els.contactForm;
    if (!form) return;

    const clearInvalid = (event) => event.target.classList.remove('invalid');
    [els.contactName, els.contactEmail, els.contactMessage].forEach((input) => {
      if (input) input.addEventListener('input', clearInvalid);
    });

    form.addEventListener('submit', (event) => {
      event.preventDefault();

      const name = els.contactName.value.trim();
      const email = els.contactEmail.value.trim();
      const message = els.contactMessage.value.trim();
      let firstInvalid = null;

      const mark = (input, invalid) => {
        if (input) input.classList.toggle('invalid', invalid);
        if (invalid && !firstInvalid) firstInvalid = input;
      };

      mark(els.contactName, name.length < 2);
      mark(els.contactEmail, !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email));
      mark(els.contactMessage, message.length < 10);

      if (firstInvalid) {
        firstInvalid.focus();
        showToast('Revisa los campos marcados del formulario.', true);
        return;
      }

      els.contactSuccess.hidden = false;
      showToast('¡Solicitud de demo registrada! Te contactaremos pronto.');
      form.reset();
      [els.contactName, els.contactEmail, els.contactMessage].forEach((input) => {
        if (input) input.classList.remove('invalid');
      });
    });
  }

  function initIndexDock() {
    const toggle = document.getElementById('indexToggle');
    const panel = document.getElementById('indexPanel');
    const backdrop = document.getElementById('indexBackdrop');
    const closeBtn = document.getElementById('indexClose');
    if (!toggle || !panel || !backdrop) return;

    const links = $$('[data-index-link]');
    const list = panel.querySelector('.index-links');
    let lastFocus = null;

    const openPanel = () => {
      lastFocus = document.activeElement;
      panel.classList.add('is-open');
      backdrop.classList.add('is-open');
      toggle.setAttribute('aria-expanded', 'true');
      document.body.classList.add('index-open');

      const active = links.find((link) => link.classList.contains('active')) || links[0];
      if (!active) return;
      setTimeout(() => {
        active.focus({ preventScroll: true });
        if (list) {
          const top = active.offsetTop - list.offsetTop;
          if (top < list.scrollTop || top + active.offsetHeight > list.scrollTop + list.clientHeight) {
            list.scrollTop = Math.max(0, top - 8);
          }
        }
      }, 80);
    };

    const closePanel = (restoreFocus = true) => {
      panel.classList.remove('is-open');
      backdrop.classList.remove('is-open');
      toggle.setAttribute('aria-expanded', 'false');
      document.body.classList.remove('index-open');
      if (restoreFocus) {
        const target = lastFocus && lastFocus !== document.body ? lastFocus : toggle;
        target.focus({ preventScroll: true });
      }
    };

    toggle.addEventListener('click', () => {
      if (panel.classList.contains('is-open')) closePanel();
      else openPanel();
    });
    if (closeBtn) closeBtn.addEventListener('click', () => closePanel());
    backdrop.addEventListener('click', () => closePanel());
    links.forEach((link) => link.addEventListener('click', () => closePanel(false)));
    document.addEventListener('keydown', (event) => {
      if (!panel.classList.contains('is-open')) return;
      if (event.key === 'Escape') {
        closePanel();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusables = Array.from(panel.querySelectorAll('a[href], button'));
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });
  }

  const PAGE_ROUTES = {
    '/proyecto': 'presentacion',
    '/equipo': 'equipo',
    '/componentes': 'componentes',
    '/problematica': 'problematica',
    '/solucion': 'solucion',
    '/objetivos': 'objetivos',
    '/metodologia': 'metodologia',
    '/presupuesto': 'presupuesto',
    '/impacto': 'impacto',
    '/conclusiones': 'conclusiones',
    '/conexiones': 'circuito',
    '/monitor': 'monitor',
    '/contacto': 'contacto'
  };

  const normalizePath = (path) => {
    const clean = (path || '/').replace(/\/+$/, '');
    return clean || '/';
  };

  function initPageRoute() {
    const path = normalizePath(window.location.pathname);
    const targetId = PAGE_ROUTES[path];
    const target = targetId ? document.getElementById(targetId) : $('main > .hero');
    if (!target) return;

    $$('main > section').forEach((section) => {
      section.hidden = section !== target;
    });

    const links = $$('[data-index-link]');
    let activeChip = null;
    links.forEach((link) => {
      const linkPath = normalizePath(new URL(link.href, window.location.origin).pathname);
      const isActive = linkPath === path;
      link.classList.toggle('active', isActive);
      if (isActive) {
        link.setAttribute('aria-current', 'page');
        if (link.classList.contains('section-chip')) activeChip = link;
      } else {
        link.removeAttribute('aria-current');
      }
    });

    const heading = targetId ? target.querySelector('h2') : null;
    if (heading) document.title = `${heading.textContent.trim()} · EcoUtmach`;

    if (activeChip) {
      const center = () => {
        const bar = document.getElementById('sectionBar');
        if (!bar) return;
        const barRect = bar.getBoundingClientRect();
        const chipRect = activeChip.getBoundingClientRect();
        if (chipRect.left >= barRect.left && chipRect.right <= barRect.right) return;
        const left = bar.scrollLeft + (chipRect.left - barRect.left) - (barRect.width - chipRect.width) / 2;
        bar.scrollTo({ left: Math.max(0, left), behavior: 'auto' });
      };
      requestAnimationFrame(center);
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(center);
    }
  }

  function initSectionScroll() {
    const bar = document.getElementById('sectionBar');
    const track = document.getElementById('sectionScroll');
    const thumb = document.getElementById('sectionScrollThumb');
    if (!bar || !track || !thumb) return;

    const update = () => {
      const maxScroll = bar.scrollWidth - bar.clientWidth;
      if (maxScroll < 2) {
        track.hidden = true;
        return;
      }
      track.hidden = false;
      const trackW = track.clientWidth;
      const thumbW = Math.max(36, Math.round((bar.clientWidth / bar.scrollWidth) * trackW));
      thumb.style.width = `${thumbW}px`;
      const maxThumb = trackW - thumbW;
      const left = maxScroll ? (bar.scrollLeft / maxScroll) * maxThumb : 0;
      thumb.style.transform = `translateX(${left}px)`;
    };

    bar.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(update);
    if ('ResizeObserver' in window) new ResizeObserver(update).observe(bar);
    requestAnimationFrame(update);

    let drag = null;

    thumb.addEventListener('pointerdown', (event) => {
      const maxScroll = bar.scrollWidth - bar.clientWidth;
      const maxThumb = track.clientWidth - thumb.offsetWidth;
      if (maxScroll <= 0 || maxThumb <= 0) return;
      drag = { x: event.clientX, from: bar.scrollLeft, ratio: maxScroll / maxThumb };
      thumb.setPointerCapture(event.pointerId);
      event.preventDefault();
    });

    thumb.addEventListener('pointermove', (event) => {
      if (!drag) return;
      bar.scrollLeft = drag.from + (event.clientX - drag.x) * drag.ratio;
    });

    const endDrag = () => {
      drag = null;
    };
    thumb.addEventListener('pointerup', endDrag);
    thumb.addEventListener('pointercancel', endDrag);

    track.addEventListener('pointerdown', (event) => {
      if (event.target === thumb) return;
      const maxScroll = bar.scrollWidth - bar.clientWidth;
      if (maxScroll <= 0) return;
      const rect = track.getBoundingClientRect();
      const ratio = (event.clientX - rect.left - thumb.offsetWidth / 2) / (rect.width - thumb.offsetWidth);
      bar.scrollLeft = Math.max(0, Math.min(1, ratio)) * maxScroll;
    });

    bar.addEventListener('wheel', (event) => {
      if (bar.scrollWidth <= bar.clientWidth) return;
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      bar.scrollLeft += event.deltaY;
    }, { passive: false });
  }

  /* ---------- Arranque ---------- */

  document.addEventListener('DOMContentLoaded', () => {
    document.documentElement.classList.add('js-ready');
    cacheElements();
    initNav();
    initPageRoute();
    initReveal();
    initContact();
    initSimulator();
    initLiveMonitor();
    initIndexDock();
    initSectionScroll();
    applyConfig();
  });
})();
