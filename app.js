(function () {
  'use strict';

  const CONFIG = window.APP_CONFIG || {};
  const API_URL = String(CONFIG.GAS_API_URL || '').trim();
  const STORAGE_KEY_NAME = 'dingde_user_name';
  const STORAGE_KEY_INSTALL_DISMISSED = 'dingde_install_dismissed';

  const state = {
    userName: (localStorage.getItem(STORAGE_KEY_NAME) || '').trim(),
    view: 'home', // 'onboarding' | 'home' | 'catalog' | 'calendar' | 'signup' | 'list' | 'agenda'
    selectedEventId: '',
    signupMode: 'self', // 'self' | 'proxy'
    signupResult: null,
    agendaEdit: false,
    loading: false,
    submitting: false,
    error: '',
    myEvents: [],
    myCalendarEvents: [],
    events: [],
    calendarItems: [],
    calendarLoaded: false,
    calendarLoading: false,
    calendarError: '',
    calendarMonthFilter: 'ALL',
    calendarSearch: '',
    calendarEmbedUrl: '',
    calendarIcsUrl: '',
    links: [],
    baseUrl: API_URL,
    usageCount: null,
    visitCounted: false,
    serverVersion: '',
    listCache: {},   // eventId -> api=list response
    agendaCache: {}, // eventId -> api=agenda response
    deferredPrompt: null,
    pendingDeepLink: null
  };

  const $topBar = document.getElementById('top-bar');
  const $main = document.getElementById('main-content');
  const $bottomNav = document.getElementById('bottom-nav');
  const $modalRoot = document.getElementById('modal-root');
  const $toastRoot = document.getElementById('toast-root');
  let toastTimer = null;

  /* ========================
   * 工具函式
   * ======================== */
  function esc(str) {
    return String(str === undefined || str === null ? '' : str).replace(/[&<>"']/g, (m) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[m]));
  }

  function showToast(msg, duration) {
    $toastRoot.textContent = msg;
    $toastRoot.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      $toastRoot.classList.add('hidden');
    }, duration || 2800);
  }

  function closeModal() {
    $modalRoot.classList.add('hidden');
    $modalRoot.innerHTML = '';
  }

  function openModal(html) {
    $modalRoot.innerHTML = `<div class="modal-card">${html}</div>`;
    $modalRoot.classList.remove('hidden');
    $modalRoot.onclick = (e) => {
      if (e.target === $modalRoot) closeModal();
    };
  }

  function isStandalone() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }

  function isIOS() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  }

  function getPwaBaseUrl() {
    return window.location.origin + window.location.pathname;
  }

  function findEvent(eventId) {
    return (
      state.events.find((e) => e.event_id === eventId) ||
      state.myEvents.find((e) => e.event_id === eventId) ||
      null
    );
  }

  /* ========================
   * GAS API 呼叫
   * ======================== */
  async function apiGet(params) {
    if (!API_URL) {
      throw new Error('尚未在 config.js 設定 GAS_API_URL');
    }
    const qs = new URLSearchParams(params);
    qs.set('_t', String(Date.now()));
    const url = API_URL + (API_URL.includes('?') ? '&' : '?') + qs.toString();
    const res = await fetch(url, { method: 'GET', redirect: 'follow' });
    if (!res.ok) throw new Error('伺服器回應錯誤（HTTP ' + res.status + '）');
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error('後端尚未更新為 API 版本，請確認已將最新的 code.js 推送並重新部署 GAS。');
    }
    if (!data.ok) throw new Error(data.message || '載入資料失敗');
    return data;
  }

  async function apiPost(payload) {
    if (!API_URL) {
      throw new Error('尚未在 config.js 設定 GAS_API_URL');
    }
    const url = API_URL + (API_URL.includes('?') ? '&' : '?') + 'api=1';
    // 使用 text/plain 避開瀏覽器 CORS OPTIONS preflight
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'follow'
    });
    if (!res.ok) throw new Error('伺服器回應錯誤（HTTP ' + res.status + '）');
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error('後端回傳格式異常，請確認 GAS 已重新部署最新版本。');
    }
    return data;
  }

  async function loadBootstrap(silent) {
    if (!silent) {
      state.loading = true;
      state.error = '';
      render();
    }
    try {
      const shouldCount = !state.visitCounted;
      const data = await apiGet({
        api: 'bootstrap',
        user_name: state.userName,
        count_visit: shouldCount ? '1' : '0'
      });
      if (shouldCount) state.visitCounted = true;
      state.myEvents = Array.isArray(data.my_events) ? data.my_events : [];
      state.myCalendarEvents = Array.isArray(data.my_calendar_events) ? data.my_calendar_events : [];
      state.events = Array.isArray(data.events) ? data.events : [];
      state.links = Array.isArray(data.links) ? data.links : [];
      if (typeof data.usage_count === 'number') state.usageCount = data.usage_count;
      if (data.app_version) state.serverVersion = data.app_version;
      if (data.calendar_embed_url) state.calendarEmbedUrl = data.calendar_embed_url;
      if (data.calendar_ics_url) state.calendarIcsUrl = data.calendar_ics_url;
      if (data.base_url) state.baseUrl = data.base_url;
      state.error = '';
    } catch (err) {
      state.error = err.message || String(err);
    } finally {
      state.loading = false;
      render();
    }
  }

  async function loadCalendarData(force, nocache) {
    if (!force && state.calendarLoaded && state.calendarItems.length > 0) {
      render();
      return;
    }
    state.calendarLoading = true;
    state.calendarError = '';
    render();
    try {
      const data = await apiGet({
        api: 'calendar',
        user_name: state.userName,
        days: '90',
        nocache: nocache ? '1' : '0'
      });
      state.calendarItems = Array.isArray(data.items) ? data.items : [];
      state.calendarLoaded = true;
      if (data.calendar_embed_url) state.calendarEmbedUrl = data.calendar_embed_url;
      if (data.calendar_ics_url) state.calendarIcsUrl = data.calendar_ics_url;
    } catch (err) {
      state.calendarError = err.message || String(err);
    } finally {
      state.calendarLoading = false;
      render();
    }
  }

  async function loadListData(eventId, force) {
    if (!force && state.listCache[eventId]) {
      render();
      return;
    }
    state.loading = true;
    state.error = '';
    render();
    try {
      const data = await apiGet({ api: 'list', event_id: eventId });
      state.listCache[eventId] = data;
    } catch (err) {
      state.error = err.message || String(err);
    } finally {
      state.loading = false;
      render();
    }
  }

  async function loadAgendaData(eventId, force) {
    if (!force && state.agendaCache[eventId]) {
      render();
      return;
    }
    state.loading = true;
    state.error = '';
    render();
    try {
      const data = await apiGet({ api: 'agenda', event_id: eventId });
      state.agendaCache[eventId] = data;
    } catch (err) {
      state.error = err.message || String(err);
    } finally {
      state.loading = false;
      render();
    }
  }

  /* ========================
   * 頁面導覽
   * ======================== */
  function go(view, opts) {
    const o = opts || {};
    state.view = view;
    state.error = '';
    if (o.eventId !== undefined) state.selectedEventId = o.eventId;
    if (o.signupMode !== undefined) state.signupMode = o.signupMode;
    if (view !== 'signup') state.signupResult = null;
    if (view !== 'agenda') state.agendaEdit = false;

    window.scrollTo({ top: 0, behavior: 'instant' });
    render();

    if (view === 'list' && state.selectedEventId) {
      loadListData(state.selectedEventId, !!o.force);
    } else if (view === 'agenda' && state.selectedEventId) {
      loadAgendaData(state.selectedEventId, !!o.force);
    } else if (view === 'calendar') {
      loadCalendarData(!!o.force, !!o.nocache);
    }
  }

  /* ========================
   * 動作：設定／修改姓名
   * ======================== */
  function saveUserName(rawName) {
    const clean = String(rawName || '').trim();
    if (!clean) {
      showToast('請輸入您的姓名');
      return false;
    }
    state.userName = clean;
    localStorage.setItem(STORAGE_KEY_NAME, clean);
    return true;
  }

  function openChangeNameModal() {
    openModal(`
      <h3 class="modal-title">👤 變更姓名</h3>
      <div class="modal-body">
        <div class="field" style="margin-bottom:0;">
          <label class="field-label" for="modal-name-input">您的姓名</label>
          <input id="modal-name-input" type="text" value="${esc(state.userName)}" placeholder="請輸入姓名" autocomplete="name"/>
          <div class="field-hint">變更後，主頁會自動切換顯示這位使用者的已報名活動。</div>
        </div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn outline sm" id="modal-cancel-btn">取消</button>
        <button type="button" class="btn sm" id="modal-save-name-btn">確定切換</button>
      </div>
    `);

    const input = document.getElementById('modal-name-input');
    setTimeout(() => { input.focus(); input.select(); }, 50);

    document.getElementById('modal-cancel-btn').onclick = closeModal;
    document.getElementById('modal-save-name-btn').onclick = async () => {
      if (!saveUserName(input.value)) return;
      state.calendarLoaded = false;
      closeModal();
      showToast('已切換為：' + state.userName);
      await loadBootstrap(false);
      if (state.view === 'calendar') await loadCalendarData(true, false);
    };
  }

  /* ========================
   * 倒數提醒 & 手機日曆鬧鐘 (.ics / Google)
   * ======================== */
  function getCountdownTagHtml(startTs, endTs) {
    if (!startTs) return '';
    const now = Date.now();
    if (endTs && now >= startTs && now <= endTs) {
      return '<span class="tag today">🔴 進行中</span>';
    }
    const nowD = new Date();
    const todayStart = new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate()).getTime();
    const startD = new Date(startTs);
    const evDayStart = new Date(startD.getFullYear(), startD.getMonth(), startD.getDate()).getTime();
    const diffDays = Math.round((evDayStart - todayStart) / 86400000);

    if (diffDays <= 0) return '<span class="tag today">🔴 今天</span>';
    if (diffDays === 1) return '<span class="tag tomorrow">🟠 明天</span>';
    if (diffDays <= 7) return `<span class="tag soon">🔔 ${diffDays} 天後</span>`;
    return `<span class="tag">📅 ${diffDays} 天後</span>`;
  }

  function formatUtcCompact(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return (
      d.getUTCFullYear() +
      pad(d.getUTCMonth() + 1) +
      pad(d.getUTCDate()) +
      'T' +
      pad(d.getUTCHours()) +
      pad(d.getUTCMinutes()) +
      pad(d.getUTCSeconds()) +
      'Z'
    );
  }

  function formatYmdCompact(ymdStr, fallbackTs) {
    const m = String(ymdStr || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return m[1] + m[2] + m[3];
    const d = new Date(fallbackTs || Date.now());
    const pad = (n) => String(n).padStart(2, '0');
    return String(d.getFullYear()) + pad(d.getMonth() + 1) + pad(d.getDate());
  }

  function buildGoogleCalendarAddUrl(item) {
    const title = String(item.title || '').trim();
    const location = String(item.location || '').trim();
    const details = String(item.description || item.note || '定德佛堂活動提醒').trim();

    let datesParam = '';
    if (item.all_day) {
      const sYmd = formatYmdCompact(item.start_at, item.start_ts);
      const eYmd = formatYmdCompact(item.end_at, (item.start_ts || Date.now()) + 86400000);
      datesParam = `${sYmd}/${eYmd}`;
    } else {
      const sTs = item.start_ts || Date.now();
      const eTs = (item.end_ts && item.end_ts > sTs) ? item.end_ts : (sTs + 3600000);
      datesParam = `${formatUtcCompact(sTs)}/${formatUtcCompact(eTs)}`;
    }

    const qs = new URLSearchParams({
      action: 'TEMPLATE',
      text: title,
      dates: datesParam,
      location: location,
      details: details,
      ctz: 'Asia/Taipei'
    });
    return 'https://calendar.google.com/calendar/render?' + qs.toString();
  }

  function escapeIcsField(s) {
    return String(s || '')
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r?\n/g, '\\n');
  }

  function downloadSingleIcs(item) {
    const nowStamp = formatUtcCompact(Date.now());
    const uid = (item.cal_event_id || item.event_id || ('ev_' + Date.now())) + '@dingde-app';
    let dtStartLine, dtEndLine;

    if (item.all_day) {
      const sYmd = formatYmdCompact(item.start_at, item.start_ts);
      const eYmd = formatYmdCompact(item.end_at, (item.start_ts || Date.now()) + 86400000);
      dtStartLine = `DTSTART;VALUE=DATE:${sYmd}`;
      dtEndLine = `DTEND;VALUE=DATE:${eYmd}`;
    } else {
      const sTs = item.start_ts || Date.now();
      const eTs = (item.end_ts && item.end_ts > sTs) ? item.end_ts : (sTs + 3600000);
      dtStartLine = `DTSTART:${formatUtcCompact(sTs)}`;
      dtEndLine = `DTEND:${formatUtcCompact(eTs)}`;
    }

    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Dingde Temple//Activity App//ZH',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      `UID:${escapeIcsField(uid)}`,
      `DTSTAMP:${nowStamp}`,
      dtStartLine,
      dtEndLine,
      `SUMMARY:${escapeIcsField(item.title || '定德佛堂活動')}`,
      `LOCATION:${escapeIcsField(item.location || '')}`,
      `DESCRIPTION:${escapeIcsField(item.description || item.note || '定德佛堂活動提醒')}`,
      'BEGIN:VALARM',
      'TRIGGER:-P1D',
      'ACTION:DISPLAY',
      `DESCRIPTION:明天活動提醒：${escapeIcsField(item.title || '')}`,
      'END:VALARM',
      'BEGIN:VALARM',
      'TRIGGER:-PT1H',
      'ACTION:DISPLAY',
      `DESCRIPTION:1小時後活動：${escapeIcsField(item.title || '')}`,
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR'
    ];

    const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeName = String(item.title || 'event').replace(/[\\/:*?"<>|]/g, '_').slice(0, 30);
    a.download = `${safeName}.ics`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast('📥 已產生日曆提醒檔，點開即可加入手機行事曆！', 3200);
  }

  function formatCalTimeLine(item) {
    if (item.all_day) {
      return item.end_date_zh
        ? `${item.start_date_zh} ~ ${item.end_date_zh}（全天）`
        : `${item.start_date_zh}（全天）`;
    }
    return `${item.start_date_zh} ${item.start_time} ~ ${item.end_date_zh} ${item.end_time}`;
  }

  function openCalendarReminderModal(item) {
    const gcalUrl = buildGoogleCalendarAddUrl(item);
    openModal(`
      <h3 class="modal-title">⏰ 加到手機日曆提醒</h3>
      <div class="modal-body">
        將這場活動加入您的手機行事曆，活動前手機就會自動跳通知提醒您！
        <div class="modal-highlight">
          <div style="font-weight:800;font-size:18px;margin-bottom:4px;">${esc(item.title)}</div>
          <div style="font-size:15px;">${esc(formatCalTimeLine(item))}</div>
          ${item.location ? `<div style="font-size:15px;">地點：${esc(item.location)}</div>` : ''}
        </div>
      </div>
      <div class="btn-stack" style="margin-top:0;">
        <a class="btn blue sm" href="${esc(gcalUrl)}" target="_blank" rel="noopener">📆 加入 Google 日曆（推薦 Android / 通用）</a>
        <button type="button" class="btn teal sm" id="modal-dl-ics">🍎 加入 iPhone / Apple 日曆（含前1天＆1小時鬧鐘）</button>
        <button type="button" class="btn outline sm" id="modal-rem-close">關閉</button>
      </div>
    `);
    document.getElementById('modal-dl-ics').onclick = () => {
      downloadSingleIcs(item);
    };
    document.getElementById('modal-rem-close').onclick = closeModal;
  }

  /* ========================
   * 動作：行事曆獨立報名／取消／看名單
   * ======================== */
  function findCalItem(calEventId) {
    return (
      state.calendarItems.find((x) => x.cal_event_id === calEventId) ||
      state.myCalendarEvents.find((x) => x.cal_event_id === calEventId) ||
      null
    );
  }

  function promptCalSignup(calEventId) {
    const item = findCalItem(calEventId);
    if (!item) return;

    openModal(`
      <h3 class="modal-title">📌 確認參加並加入提醒</h3>
      <div class="modal-body">
        確定要以 <strong>${esc(state.userName)}</strong> 加入此行事曆行程嗎？<br/>
        <span style="font-size:15px;color:var(--text-muted);">加入後會顯示在您的主頁提醒清單，並同步記錄至行事曆參加名單。</span>
        <div class="modal-highlight">
          <div style="font-weight:800;font-size:19px;margin-bottom:4px;">📅 ${esc(item.title)}</div>
          <div style="font-size:16px;">時間：${esc(formatCalTimeLine(item))}</div>
          ${item.location ? `<div style="font-size:16px;">地點：${esc(item.location)}</div>` : ''}
        </div>
        <div class="field" style="margin-top:12px;margin-bottom:0;">
          <label class="field-label" for="cal-remark-input" style="font-size:16px;">備註（選填）</label>
          <input id="cal-remark-input" type="text" maxlength="60" placeholder="例如：會提早到、開車共乘"/>
        </div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn outline sm" id="cal-join-no">先不要</button>
        <button type="button" class="btn green sm" id="cal-join-yes">✅ 確定參加</button>
      </div>
    `);

    document.getElementById('cal-join-no').onclick = closeModal;
    document.getElementById('cal-join-yes').onclick = async () => {
      const btn = document.getElementById('cal-join-yes');
      const remark = document.getElementById('cal-remark-input').value.trim();
      btn.disabled = true;
      btn.textContent = '加入中…';
      try {
        const res = await apiPost({
          action: 'calendar_signup',
          cal_event_id: item.cal_event_id,
          title: item.title,
          start_at: item.start_at,
          end_at: item.end_at,
          all_day: !!item.all_day,
          location: item.location || '',
          user_names: [state.userName],
          remark
        });
        if (res.ok) {
          // 同步更新前端快取
          item.is_registered = true;
          item.count = res.count;
          item.participants = res.participants || [];
          item.my_remark = remark;
          await loadBootstrap(true);
          if (state.view === 'calendar') render();

          // 成功後立刻提供「順便加到手機日曆鬧鐘」
          openModal(`
            <div class="result-box success" style="margin-bottom:14px;padding:14px;">
              <div class="result-title" style="font-size:22px;">✅ 已加入提醒與名單</div>
              <div>已將「${esc(item.title)}」加入您的主頁提醒清單！</div>
            </div>
            <div class="modal-body" style="font-size:16px;margin-bottom:14px;">
              要不要順便把這場行程加進手機日曆，讓手機在活動前響鈴提醒您？
            </div>
            <div class="btn-stack" style="margin-top:0;">
              <button type="button" class="btn teal sm" id="post-join-rem">⏰ 順便加到手機日曆提醒</button>
              <button type="button" class="btn outline sm" id="post-join-done">不用了，完成</button>
            </div>
          `);
          document.getElementById('post-join-rem').onclick = () => openCalendarReminderModal(item);
          document.getElementById('post-join-done').onclick = closeModal;
        } else {
          closeModal();
          showToast('❌ ' + (res.message || '加入失敗'), 3800);
        }
      } catch (err) {
        closeModal();
        showToast('❌ 加入失敗：' + err.message, 3800);
      }
    };
  }

  function promptCalCancel(calEventId, targetName, onAfter) {
    const item = findCalItem(calEventId);
    const title = item ? item.title : calEventId;
    const uname = targetName || state.userName;

    openModal(`
      <h3 class="modal-title">取消行事曆參加</h3>
      <div class="modal-body">
        確定要取消 <strong>${esc(uname)}</strong> 在「${esc(title)}」的參加與提醒嗎？
      </div>
      <div class="btn-row">
        <button type="button" class="btn outline sm" id="cal-can-no">返回</button>
        <button type="button" class="btn danger sm" id="cal-can-yes">確定取消</button>
      </div>
    `);

    document.getElementById('cal-can-no').onclick = closeModal;
    document.getElementById('cal-can-yes').onclick = async () => {
      const btn = document.getElementById('cal-can-yes');
      btn.disabled = true;
      btn.textContent = '處理中…';
      try {
        const res = await apiPost({
          action: 'calendar_cancel',
          cal_event_id: calEventId,
          user_name: uname,
          reason: ''
        });
        closeModal();
        if (res.ok) {
          const foundInCal = state.calendarItems.find((x) => x.cal_event_id === calEventId);
          if (foundInCal) {
            foundInCal.count = res.count;
            foundInCal.participants = res.participants || [];
            if (uname === state.userName) foundInCal.is_registered = false;
          }
          showToast('✅ 已取消 ' + res.user_name + ' 的參加');
          await loadBootstrap(true);
          if (typeof onAfter === 'function') onAfter();
        } else {
          showToast('❌ ' + (res.message || '取消失敗'), 3500);
        }
      } catch (err) {
        closeModal();
        showToast('❌ 取消失敗：' + err.message, 3500);
      }
    };
  }

  function openCalParticipantsModal(calEventId) {
    const item = findCalItem(calEventId);
    if (!item) return;
    const parts = Array.isArray(item.participants) ? item.participants : [];

    const listHtml = parts.length > 0
      ? parts.map((p, idx) => `
          <div class="participant-row">
            <div>
              <strong>${idx + 1}. ${esc(p.user_name)}</strong>
              ${p.remark ? `<div style="font-size:14px;color:var(--text-muted);">💬 ${esc(p.remark)}</div>` : ''}
            </div>
            <button type="button" class="btn outline-danger sm" style="width:auto;min-height:34px;padding:4px 10px;font-size:13px;" data-cal-del="${esc(p.user_name)}">取消</button>
          </div>
        `).join('')
      : `<div style="text-align:center;color:var(--text-muted);padding:12px 0;">目前尚無人登記參加</div>`;

    openModal(`
      <h3 class="modal-title">👥 參加名單（${parts.length} 人）</h3>
      <div class="modal-body" style="margin-bottom:10px;">
        <div style="font-weight:700;font-size:17px;">📅 ${esc(item.title)}</div>
        <div style="font-size:14px;color:var(--text-muted);">${esc(formatCalTimeLine(item))}</div>
        <div class="modal-scroll-list">${listHtml}</div>

        <form id="cal-proxy-form" style="margin-top:12px;">
          <div class="field" style="margin-bottom:8px;">
            <label class="field-label" style="font-size:16px;" for="cal-proxy-names">幫親友／多人加入名單</label>
            <input id="cal-proxy-names" type="text" placeholder="輸入姓名（多位請用空白隔開）" required/>
          </div>
          <div class="field" style="margin-bottom:8px;">
            <input id="cal-proxy-remark" type="text" placeholder="備註（選填）" maxlength="60"/>
          </div>
          <button type="submit" class="btn green sm" id="cal-proxy-submit">+ 加入參加名單</button>
        </form>
      </div>
      <div class="btn-row">
        <button type="button" class="btn blue sm" id="cal-copy-list">📋 複製名單</button>
        <button type="button" class="btn outline sm" id="cal-parts-close">關閉</button>
      </div>
    `);

    document.getElementById('cal-parts-close').onclick = closeModal;
    document.getElementById('cal-copy-list').onclick = () => {
      const header = `📅 ${item.title}\n⏰ ${formatCalTimeLine(item)}${item.location ? '\n📍 ' + item.location : ''}\n共 ${parts.length} 人參加：\n`;
      const hasRemark = parts.some((p) => p.remark && String(p.remark).trim());
      let body = '';
      if (!hasRemark) {
        body = formatCompactNameLines(
          parts.map((p, i) => ({ num: i + 1, name: String(p.user_name || '').trim() })),
          3
        );
      } else {
        body = parts.map((p, i) => `${i + 1}. ${p.user_name}${p.remark ? '（' + p.remark + '）' : ''}`).join('\n');
      }
      copyToClipboard(header + (body || '（尚無人登記）'), '✅ 已複製參加名單，可直接貼到 LINE');
    };

    $modalRoot.querySelectorAll('[data-cal-del]').forEach((btn) => {
      btn.onclick = () => {
        const nm = btn.getAttribute('data-cal-del');
        promptCalCancel(calEventId, nm, () => openCalParticipantsModal(calEventId));
      };
    });

    document.getElementById('cal-proxy-form').onsubmit = async (e) => {
      e.preventDefault();
      const namesVal = document.getElementById('cal-proxy-names').value.trim();
      const remarkVal = document.getElementById('cal-proxy-remark').value.trim();
      if (!namesVal) return;
      const btn = document.getElementById('cal-proxy-submit');
      btn.disabled = true;
      btn.textContent = '加入中…';
      try {
        const res = await apiPost({
          action: 'calendar_signup',
          cal_event_id: item.cal_event_id,
          title: item.title,
          start_at: item.start_at,
          end_at: item.end_at,
          all_day: !!item.all_day,
          location: item.location || '',
          user_names: namesVal,
          remark: remarkVal
        });
        if (res.ok) {
          item.count = res.count;
          item.participants = res.participants || [];
          if ((res.added || []).includes(state.userName)) item.is_registered = true;
          showToast('✅ 已新增：' + (res.added || []).join('、'));
          await loadBootstrap(true);
          openCalParticipantsModal(calEventId);
        } else {
          showToast('❌ ' + (res.message || '加入失敗'), 3500);
          btn.disabled = false;
          btn.textContent = '+ 加入參加名單';
        }
      } catch (err) {
        showToast('❌ 加入失敗：' + err.message, 3500);
        btn.disabled = false;
        btn.textContent = '+ 加入參加名單';
      }
    };
  }

  /* ========================
   * 動作：一鍵報名（含防誤觸確認）
   * ======================== */
  function promptQuickSignup(eventId) {
    const ev = findEvent(eventId);
    if (!ev) return;

    openModal(`
      <h3 class="modal-title">⚡ 確認一鍵報名</h3>
      <div class="modal-body">
        確定要以 <strong>${esc(state.userName)}</strong> 報名以下活動嗎？
        <div class="modal-highlight">
          <div style="font-weight:800;font-size:19px;margin-bottom:4px;">🌸 ${esc(ev.title)}</div>
          <div style="font-size:16px;">時間：${esc(ev.start_date_zh)} ${esc(ev.start_time)} ~ ${esc(ev.end_date_zh)} ${esc(ev.end_time)}</div>
          <div style="font-size:16px;">地點：${esc(ev.location || '-')}</div>
        </div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn outline sm" id="quick-cancel">先不要</button>
        <button type="button" class="btn green sm" id="quick-confirm">✅ 確定報名</button>
      </div>
    `);

    document.getElementById('quick-cancel').onclick = closeModal;
    document.getElementById('quick-confirm').onclick = async () => {
      const btn = document.getElementById('quick-confirm');
      btn.disabled = true;
      btn.textContent = '報名中…';
      try {
        const res = await apiPost({
          action: 'signup',
          event_id: eventId,
          user_names: [state.userName],
          phone: '',
          remark: '',
          extra: {}
        });
        closeModal();
        if (res.ok) {
          showToast('✅ ' + state.userName + ' 已完成報名！', 3200);
          if (state.view === 'list' && state.selectedEventId === eventId) {
            await Promise.all([loadBootstrap(true), loadListData(eventId, true)]);
          } else {
            delete state.listCache[eventId];
            await loadBootstrap(true);
          }
        } else {
          showToast('❌ ' + (res.message || '報名失敗'), 4000);
          await loadBootstrap(true);
        }
      } catch (err) {
        closeModal();
        showToast('❌ 報名失敗：' + err.message, 4000);
      }
    };
  }

  /* ========================
   * 動作：取消報名（含防誤觸確認）
   * ======================== */
  function promptCancelRegistration(eventId, targetName, onDone) {
    const ev = findEvent(eventId) || (state.listCache[eventId] && state.listCache[eventId].ev);
    const title = ev ? ev.title : eventId;
    const defaultName = targetName || state.userName;

    openModal(`
      <h3 class="modal-title">取消報名確認</h3>
      <div class="modal-body">
        確定要取消 <strong>${esc(defaultName)}</strong> 在「${esc(title)}」的報名嗎？
        <div class="field" style="margin-top:12px;margin-bottom:0;">
          <label class="field-label" for="cancel-reason-input" style="font-size:16px;">取消原因（選填）</label>
          <input id="cancel-reason-input" type="text" placeholder="例如：臨時有事"/>
        </div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn outline sm" id="cancel-no">返回</button>
        <button type="button" class="btn danger sm" id="cancel-yes">確定取消</button>
      </div>
    `);

    document.getElementById('cancel-no').onclick = closeModal;
    document.getElementById('cancel-yes').onclick = async () => {
      const btn = document.getElementById('cancel-yes');
      const reason = document.getElementById('cancel-reason-input').value.trim();
      btn.disabled = true;
      btn.textContent = '處理中…';
      try {
        const res = await apiPost({
          action: 'cancel',
          event_id: eventId,
          user_name: defaultName,
          reason
        });
        closeModal();
        if (res.ok) {
          showToast('✅ 已取消 ' + res.user_name + ' 的報名', 3200);
          if (typeof onDone === 'function') {
            await Promise.all([loadBootstrap(true), onDone()]);
          } else {
            delete state.listCache[eventId];
            await loadBootstrap(true);
          }
        } else {
          showToast('❌ ' + (res.message || '取消失敗'), 4000);
        }
      } catch (err) {
        closeModal();
        showToast('❌ 取消失敗：' + err.message, 4000);
      }
    };
  }

  /* ========================
   * 動作：開啟後台管理
   * ======================== */
  function openAdminPage() {
    const pwd = window.prompt('請輸入管理密碼：');
    if (pwd === null) return;
    if (pwd === '1234') {
      const target = (state.baseUrl || API_URL) + '?page=admin&token=1234';
      window.open(target, '_blank');
    } else {
      alert('密碼錯誤');
    }
  }

  /* ========================
   * LINE 文字組裝（半形空格、3 位一排、超過 3 字自動換行）
   * ======================== */
  function formatCompactNameLines(items, perLine) {
    const lines = [];
    let buf = [];
    const limit = perLine || 3;
    items.forEach((it) => {
      const baseName = String(it.name || '').replace(/\s*🚙$/, '').trim();
      const isLong = Array.from(baseName).length > 3;
      const token = `${it.num}.${it.name}`;
      if (isLong) {
        if (buf.length > 0) {
          lines.push(buf.join(' '));
          buf = [];
        }
        lines.push(token);
      } else {
        buf.push(token);
        if (buf.length >= limit) {
          lines.push(buf.join(' '));
          buf = [];
        }
      }
    });
    if (buf.length > 0) lines.push(buf.join(' '));
    return lines.join('\n');
  }

  function buildLINEText(data, options) {
    const { includeNote = false, includeRemark = false, includePoll = false } = options || {};
    const ev = data.ev || {};
    const rows = data.rows || [];
    const total = data.total || 0;
    const drivingCount = typeof data.driving_count === 'number' ? data.driving_count : 0;
    const voteResults = data.vote_results || [];

    const headerLines = [
      `🌸 活動名稱：${(ev.title || '').trim()}`,
      `⏰ 時間：${ev.start_date_zh} ${ev.start_time} ~ ${ev.end_date_zh} ${ev.end_time}`,
      `📍 地點：${ev.location || '-'}`
    ];

    if (includeNote && ev.note && ev.note.trim()) {
      headerLines.push(`📝 備註：\n${ev.note.trim()}`);
    }
    if (drivingCount > 0) {
      headerLines.push(`🚙 共 ${drivingCount} 車`);
    }

    const segments = [headerLines.join('\n')];

    if (includePoll && voteResults.length > 0) {
      let pollText = '📊 【投票/調查結果】\n';
      pollText += voteResults
        .map((v) => {
          let optText = (v.options || [])
            .map((o) => `• ${o.text}：${o.count}人 (${o.percent}%)`)
            .join('\n');
          if (v.others) {
            optText += `\n• 其他：${v.others.count}人 (${v.others.percent}%)`;
          }
          return `▶ ${v.label}（共 ${v.total} 票）\n${optText}`;
        })
        .join('\n\n');
      segments.push(pollText);
    }

    const PER_LINE = 3;
    const totalLine = `總人數（pax）：${total}`;
    let hasPerRowDetail = false;
    const rowItems = rows.map((r, idx) => {
      const details = [];
      if (includeRemark && r.remark && String(r.remark).trim()) {
        details.push(`- 備註：${String(r.remark).trim()}`);
      }
      if (includePoll && r.extra_text && String(r.extra_text).trim() !== '') {
        const extras = String(r.extra_text)
          .split(/[,;；、\n]/)
          .map((s) => s.trim())
          .filter(Boolean);
        extras.forEach((e) => {
          if (e !== '是否開車：是' && e !== '是否開車：否') {
            details.push(`- ${e}`);
          }
        });
      }
      if (details.length > 0) hasPerRowDetail = true;
      return { num: idx + 1, name: String(r.user_name || '').trim(), details };
    });

    let listBody = '';
    if (!hasPerRowDetail) {
      listBody = formatCompactNameLines(rowItems, PER_LINE);
    } else {
      listBody = rowItems.map((it) => {
        let block = `${it.num}. ${it.name}`;
        if (it.details.length > 0) block += '\n' + it.details.join('\n');
        return block;
      }).join('\n');
    }

    segments.push(totalLine + (listBody ? '\n' + listBody : ''));

    const signupLink = `報名：${getPwaBaseUrl()}?view=signup&event_id=${encodeURIComponent(ev.event_id || '')}`;
    segments.push(signupLink);

    return segments.join('\n\n');
  }

  function copyToClipboard(text, successMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(() => showToast(successMsg))
        .catch(() => fallbackCopy(text, successMsg));
    } else {
      fallbackCopy(text, successMsg);
    }
  }

  function fallbackCopy(text, successMsg) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      showToast(successMsg);
    } catch (e) {
      showToast('複製失敗，請手動複製');
    }
    document.body.removeChild(ta);
  }

  /* ========================
   * 渲染：頂部列 & 底部列
   * ======================== */
  function renderChrome() {
    if (state.view === 'onboarding') {
      $topBar.classList.add('hidden');
      $bottomNav.classList.add('hidden');
      $main.classList.add('no-nav');
      return;
    }

    const isMainTab = state.view === 'home' || state.view === 'catalog' || state.view === 'calendar';
    $topBar.classList.remove('hidden');

    let titleText = CONFIG.APP_NAME || '定德佛堂活動報名';
    if (state.view === 'catalog') titleText = '活動列表';
    else if (state.view === 'calendar') titleText = '佛堂行事曆';
    else if (state.view === 'signup') titleText = state.signupMode === 'proxy' ? '幫親友／多人報名' : '填寫調查並報名';
    else if (state.view === 'list') titleText = '報名名單';
    else if (state.view === 'agenda') titleText = '活動流程 / 人員安排';

    $topBar.innerHTML = `
      <div class="top-bar-left">
        ${!isMainTab ? `<button type="button" class="icon-btn" id="btn-back">← 返回</button>` : ''}
        <h1 class="top-bar-title">${esc(titleText)}</h1>
      </div>
      <div class="top-bar-actions">
        <button type="button" class="icon-btn" id="btn-user-chip" title="切換姓名">👤 ${esc(state.userName)}</button>
        <button type="button" class="icon-btn" id="btn-refresh" title="重新整理">🔄</button>
      </div>
    `;

    const backBtn = document.getElementById('btn-back');
    if (backBtn) {
      backBtn.onclick = () => {
        if (state.view === 'agenda' && state.agendaEdit) {
          state.agendaEdit = false;
          render();
          return;
        }
        if (state.view === 'agenda') {
          go('list', { eventId: state.selectedEventId });
        } else {
          go('catalog');
        }
      };
    }

    document.getElementById('btn-user-chip').onclick = openChangeNameModal;
    document.getElementById('btn-refresh').onclick = async () => {
      showToast('正在更新最新資料…', 1500);
      if (state.view === 'list' && state.selectedEventId) {
        await loadListData(state.selectedEventId, true);
      } else if (state.view === 'agenda' && state.selectedEventId) {
        await loadAgendaData(state.selectedEventId, true);
      } else if (state.view === 'calendar') {
        await loadCalendarData(true, true);
      } else {
        await loadBootstrap(false);
      }
    };

    if (isMainTab) {
      $bottomNav.classList.remove('hidden');
      $main.classList.remove('no-nav');
      const openCount = state.events.filter((e) => e.status && e.status.code === 'open').length;
      const myTotalCount = state.myEvents.length + state.myCalendarEvents.length;
      $bottomNav.innerHTML = `
        <button type="button" class="nav-tab ${state.view === 'home' ? 'active' : ''}" id="tab-home">
          <span class="nav-icon">🏠</span>
          <span>我的活動${myTotalCount > 0 ? `<span class="nav-badge">${myTotalCount}</span>` : ''}</span>
        </button>
        <button type="button" class="nav-tab ${state.view === 'catalog' ? 'active' : ''}" id="tab-catalog">
          <span class="nav-icon">📋</span>
          <span>活動列表${openCount > 0 ? `<span class="nav-badge">${openCount}</span>` : ''}</span>
        </button>
        <button type="button" class="nav-tab ${state.view === 'calendar' ? 'active' : ''}" id="tab-calendar">
          <span class="nav-icon">📅</span>
          <span>行事曆</span>
        </button>
      `;
      document.getElementById('tab-home').onclick = () => go('home');
      document.getElementById('tab-catalog').onclick = () => go('catalog');
      document.getElementById('tab-calendar').onclick = () => go('calendar');
    } else {
      $bottomNav.classList.add('hidden');
      $main.classList.add('no-nav');
    }
  }

  /* ========================
   * 渲染：首次使用姓名設定
   * ======================== */
  function renderOnboarding() {
    $main.innerHTML = `
      <div class="onboarding-wrap">
        <div class="onboarding-card">
          <img class="onboarding-icon" src="./icon-192.png" alt="定德佛堂活動報名"/>
          <h2 class="onboarding-title">${esc(CONFIG.APP_NAME || '定德佛堂活動報名')}</h2>
          <p class="onboarding-desc">
            第一次使用請先輸入您的姓名，<br/>
            以後就能直接查看自己的活動並一鍵報名！
          </p>
          <form id="onboarding-form" style="text-align:left;">
            <div class="field">
              <label class="field-label" for="onboarding-name">您的姓名</label>
              <input id="onboarding-name" type="text" required placeholder="例如：王小明" autocomplete="name"/>
              <div class="field-hint">姓名會記在這支手機上，之後可隨時在右上角修改。</div>
            </div>
            <button type="submit" class="btn">開始使用</button>
          </form>
        </div>
      </div>
    `;

    const input = document.getElementById('onboarding-name');
    setTimeout(() => input.focus(), 100);

    document.getElementById('onboarding-form').onsubmit = async (e) => {
      e.preventDefault();
      if (!saveUserName(input.value)) return;
      state.view = 'home';
      await loadBootstrap(false);
      applyPendingDeepLink();
    };
  }

  /* ========================
   * 渲染：主頁（我的活動）
   * ======================== */
  function renderInstallBannerHtml() {
    if (isStandalone()) return '';
    if (localStorage.getItem(STORAGE_KEY_INSTALL_DISMISSED) === '1') return '';

    if (state.deferredPrompt) {
      return `
        <div class="install-banner">
          <div class="install-banner-title">📲 安裝到手機桌面</div>
          <p class="install-banner-text">安裝後就像 App 一樣，從桌面點一下就能直接報名！</p>
          <div class="btn-row">
            <button type="button" class="btn sm outline" id="btn-dismiss-install">先不用</button>
            <button type="button" class="btn sm" id="btn-trigger-install">一鍵加到桌面</button>
          </div>
        </div>
      `;
    }

    if (isIOS()) {
      return `
        <div class="install-banner">
          <div class="install-banner-title">📲 加到 iPhone 主畫面（像 App 一樣點開）</div>
          <p class="install-banner-text">
            1. 請先用 <strong>Safari</strong> 開啟此頁<br/>
            2. 點畫面下方的「<strong>分享 ⬆️</strong>」圖示<br/>
            3. 往下滑選擇「<strong>加入主畫面</strong>」→ 按「新增」
          </p>
          <button type="button" class="btn sm outline" id="btn-dismiss-install">我知道了</button>
        </div>
      `;
    }

    return `
      <div class="install-banner">
        <div class="install-banner-title">📲 加到手機桌面</div>
        <p class="install-banner-text">點瀏覽器右上角選單（⋮）→ 選擇「加到主畫面」或「安裝應用程式」，以後一按就能開啟。</p>
        <button type="button" class="btn sm outline" id="btn-dismiss-install">我知道了</button>
      </div>
    `;
  }

  function renderHome() {
    if (state.loading && state.myEvents.length === 0 && state.events.length === 0) {
      $main.innerHTML = `<div class="loading-box"><div class="spinner"></div>正在載入您的活動資料…</div>`;
      return;
    }

    if (state.error) {
      $main.innerHTML = `
        <div class="result-box error">
          <div class="result-title">讀取失敗</div>
          <div>${esc(state.error)}</div>
        </div>
        <button type="button" class="btn" id="btn-retry">重新嘗試</button>
      `;
      document.getElementById('btn-retry').onclick = () => loadBootstrap(false);
      return;
    }

    const openCount = state.events.filter((e) => e.status && e.status.code === 'open').length;

    const myCardsHtml = state.myEvents.length > 0
      ? state.myEvents.map((ev) => {
          const myReg = ev.my_registration || {};
          const regDetails = [];
          if (myReg.extra_text) regDetails.push(myReg.extra_text);
          if (myReg.remark) regDetails.push('備註：' + myReg.remark);

          return `
            <article class="card card-registered">
              <div class="ev-top">
                ${ev.cover_url ? `<img class="ev-cover" src="${esc(ev.cover_url)}" alt="" onerror="this.style.display='none'"/>` : ''}
                <div style="flex:1;min-width:0;">
                  <div class="ev-title">🌸 ${esc(ev.title)}</div>
                </div>
              </div>

              <div class="tags-row">
                <span class="tag registered">✅ 已報名</span>
                ${getCountdownTagHtml(ev.start_ts, ev.end_ts)}
                ${myReg.driving ? `<span class="tag open">🚙 開車</span>` : ''}
                ${ev.status && ev.status.used !== undefined ? `<span class="tag">目前 ${ev.status.used} 人${ev.capacity ? ' / 上限 ' + ev.capacity : ''}</span>` : ''}
              </div>

              <div class="ev-meta">
                時間：
                <span class="line">${esc(ev.start_date_zh)} ${esc(ev.start_time)}</span>
                <span class="line"> ~ ${esc(ev.end_date_zh)} ${esc(ev.end_time)}</span>
              </div>
              <div class="ev-meta">地點：${esc(ev.location || '-')}</div>

              ${ev.note ? `<div class="ev-note"><strong>備註：</strong>${esc(ev.note)}</div>` : ''}

              ${regDetails.length > 0 ? `
                <div class="my-reg-box">
                  <strong>我的填寫內容：</strong>${esc(regDetails.join('； '))}
                </div>
              ` : ''}

              <div class="btn-row">
                <button type="button" class="btn blue sm" data-action="list" data-id="${esc(ev.event_id)}">📋 查看名單</button>
                <button type="button" class="btn orange sm" data-action="agenda" data-id="${esc(ev.event_id)}">📑 活動流程</button>
              </div>
              <div class="btn-row" style="margin-top:8px;">
                <button type="button" class="btn outline-teal sm" data-action="remind-ev" data-id="${esc(ev.event_id)}">⏰ 加手機日曆</button>
                <button type="button" class="btn outline-danger sm" data-action="cancel-self" data-id="${esc(ev.event_id)}">✕ 取消報名</button>
              </div>
              ${ev.status && ev.status.code === 'open'
                ? `<div style="margin-top:8px;"><button type="button" class="btn outline-primary sm" data-action="proxy" data-id="${esc(ev.event_id)}">👥 幫親友／多人報名</button></div>`
                : ''
              }
            </article>
          `;
        }).join('')
      : `
        <div class="empty-state">
          <div class="empty-emoji">🌸</div>
          <div style="font-size:19px;font-weight:700;color:var(--text);margin-bottom:6px;">目前沒有尚未結束的正式報名活動</div>
          <div style="font-size:16px;">點上方「活動列表」即可一鍵報名近期活動！</div>
        </div>
      `;

    const myCalCardsHtml = state.myCalendarEvents.length > 0
      ? state.myCalendarEvents.map((item) => `
          <article class="card card-calendar card-cal-item is-joined">
            <div class="ev-title">📅 ${esc(item.title)}</div>
            <div class="tags-row">
              <span class="tag cal-badge">🔔 行事曆提醒</span>
              ${getCountdownTagHtml(item.start_ts, item.end_ts)}
              <span class="tag">👥 ${item.count || 1} 人參加</span>
            </div>
            <div class="ev-meta">時間：${esc(formatCalTimeLine(item))}</div>
            ${item.location ? `<div class="ev-meta">地點：${esc(item.location)}</div>` : ''}
            ${item.my_remark ? `<div class="my-reg-box"><strong>我的備註：</strong>${esc(item.my_remark)}</div>` : ''}

            <div class="btn-row">
              <button type="button" class="btn teal sm" data-cal-action="remind" data-cid="${esc(item.cal_event_id)}">⏰ 加手機日曆</button>
              <button type="button" class="btn blue sm" data-cal-action="parts" data-cid="${esc(item.cal_event_id)}">👥 名單（${item.count || 1}）</button>
            </div>
            <div style="margin-top:8px;">
              <button type="button" class="btn outline-danger sm" data-cal-action="cancel" data-cid="${esc(item.cal_event_id)}">✕ 取消參加與提醒</button>
            </div>
          </article>
        `).join('')
      : `
        <div class="empty-state" style="padding:20px 14px;">
          <div style="font-size:17px;font-weight:700;color:var(--text);margin-bottom:6px;">尚未從佛堂行事曆加入任何提醒</div>
          <div style="font-size:15px;margin-bottom:12px;">看到行事曆上想參加的班會或法會，按一下即可加入這裡的提醒清單！</div>
          <button type="button" class="btn teal sm" style="width:auto;" id="btn-empty-go-cal">📅 瀏覽佛堂行事曆</button>
        </div>
      `;

    const linksHtml = state.links.length > 0
      ? `
        <div class="section-header">
          <h2 class="section-title">🔗 常用快速連結</h2>
        </div>
        <div class="btn-wrap">
          ${state.links.map((lk) => `<a class="btn green sm" href="${esc(lk.url)}" target="_blank" rel="noopener">${esc(lk.label)}</a>`).join('')}
        </div>
      `
      : '';

    const totalUpcoming = state.myEvents.length + state.myCalendarEvents.length;

    $main.innerHTML = `
      <section class="hero-card">
        <h2 class="hero-greeting">👋 ${esc(state.userName)}，您好！</h2>
        <p class="hero-sub">
          ${totalUpcoming > 0
            ? `您近期共有 <strong>${state.myEvents.length}</strong> 場正式活動、<strong>${state.myCalendarEvents.length}</strong> 場行事曆提醒`
            : `目前有 <strong>${openCount}</strong> 場開放報名中的活動`
          }
        </p>
        <div class="btn-stack" style="margin-top:0;">
          <button type="button" class="btn" id="btn-go-catalog">
            📋 前往活動列表（正式報名）
          </button>
          <button type="button" class="btn teal sm" id="btn-go-calendar">
            📅 瀏覽佛堂行事曆（看行程／加提醒）
          </button>
        </div>
      </section>

      <div class="section-header">
        <h2 class="section-title">🌸 我近期報名的活動</h2>
      </div>
      ${myCardsHtml}

      <div class="section-header">
        <h2 class="section-title">🔔 我的行事曆提醒</h2>
      </div>
      ${myCalCardsHtml}

      ${linksHtml}
      ${renderInstallBannerHtml()}

      <div class="footer-admin">
        <button type="button" class="btn outline sm" style="width:auto;" id="btn-admin">⚙️ 管理活動後台</button>
      </div>

      <div class="app-meta-footer">
        版本 ${esc(CONFIG.APP_VERSION || state.serverVersion || 'v1.3')}${state.usageCount !== null ? ` ｜ 累計使用 ${state.usageCount} 次` : ''}
      </div>
    `;

    document.getElementById('btn-go-catalog').onclick = () => go('catalog');
    document.getElementById('btn-go-calendar').onclick = () => go('calendar');
    const emptyGoCal = document.getElementById('btn-empty-go-cal');
    if (emptyGoCal) emptyGoCal.onclick = () => go('calendar');
    document.getElementById('btn-admin').onclick = openAdminPage;

    $main.querySelectorAll('[data-action]').forEach((btn) => {
      const act = btn.getAttribute('data-action');
      const eid = btn.getAttribute('data-id');
      btn.onclick = () => {
        if (act === 'list') go('list', { eventId: eid, force: true });
        else if (act === 'agenda') go('agenda', { eventId: eid, force: true });
        else if (act === 'proxy') go('signup', { eventId: eid, signupMode: 'proxy' });
        else if (act === 'cancel-self') promptCancelRegistration(eid, state.userName);
        else if (act === 'remind-ev') {
          const evObj = findEvent(eid);
          if (evObj) openCalendarReminderModal(evObj);
        }
      };
    });

    $main.querySelectorAll('[data-cal-action]').forEach((btn) => {
      const act = btn.getAttribute('data-cal-action');
      const cid = btn.getAttribute('data-cid');
      btn.onclick = () => {
        const item = findCalItem(cid);
        if (act === 'remind' && item) openCalendarReminderModal(item);
        else if (act === 'parts') openCalParticipantsModal(cid);
        else if (act === 'cancel') promptCalCancel(cid, state.userName);
      };
    });

    const dismissBtn = document.getElementById('btn-dismiss-install');
    if (dismissBtn) {
      dismissBtn.onclick = () => {
        localStorage.setItem(STORAGE_KEY_INSTALL_DISMISSED, '1');
        render();
      };
    }

    const triggerBtn = document.getElementById('btn-trigger-install');
    if (triggerBtn && state.deferredPrompt) {
      triggerBtn.onclick = async () => {
        state.deferredPrompt.prompt();
        await state.deferredPrompt.userChoice;
        state.deferredPrompt = null;
        render();
      };
    }
  }

  /* ========================
   * 渲染：活動列表（原 catalog）
   * ======================== */
  function renderCatalog() {
    if (state.loading && state.events.length === 0) {
      $main.innerHTML = `<div class="loading-box"><div class="spinner"></div>正在載入活動列表…</div>`;
      return;
    }

    if (state.error) {
      $main.innerHTML = `
        <div class="result-box error">
          <div class="result-title">讀取失敗</div>
          <div>${esc(state.error)}</div>
        </div>
        <button type="button" class="btn" id="btn-retry">重新嘗試</button>
      `;
      document.getElementById('btn-retry').onclick = () => loadBootstrap(false);
      return;
    }

    if (state.events.length === 0) {
      $main.innerHTML = `
        <div class="empty-state">
          <div class="empty-emoji">🌸</div>
          <div style="font-size:20px;font-weight:700;color:var(--text);">目前沒有開放中的活動</div>
        </div>
      `;
      return;
    }

    const cardsHtml = state.events.map((ev) => {
      const st = ev.status || { code: 'open', text: '可報名', used: 0 };
      const isOpen = st.code === 'open';

      let primaryButtonsHtml = '';
      if (isOpen) {
        if (ev.is_registered) {
          primaryButtonsHtml = `
            <div class="btn-row">
              <button type="button" class="btn outline-primary sm" data-action="proxy" data-id="${esc(ev.event_id)}">👥 幫親友／多人報名</button>
              <button type="button" class="btn outline-danger sm" data-action="cancel-self" data-id="${esc(ev.event_id)}">✕ 取消我的報名</button>
            </div>
          `;
        } else if (!ev.has_survey) {
          primaryButtonsHtml = `
            <div class="btn-stack">
              <button type="button" class="btn green" data-action="quick-signup" data-id="${esc(ev.event_id)}">⚡ 一鍵報名（${esc(state.userName)}）</button>
              <button type="button" class="btn outline-primary sm" data-action="proxy" data-id="${esc(ev.event_id)}">👥 幫親友／多人報名</button>
            </div>
          `;
        } else {
          primaryButtonsHtml = `
            <div class="btn-stack">
              <button type="button" class="btn" data-action="survey-signup" data-id="${esc(ev.event_id)}">📝 填寫調查並報名</button>
              <button type="button" class="btn outline-primary sm" data-action="proxy" data-id="${esc(ev.event_id)}">👥 幫親友／多人報名</button>
            </div>
          `;
        }
      } else {
        primaryButtonsHtml = `
          <div style="color:var(--text-muted);font-size:16px;margin-top:8px;">（${esc(st.text)}，暫不開放報名）</div>
        `;
      }

      return `
        <article class="card ${ev.is_registered ? 'card-registered' : ''}">
          <div class="ev-top">
            ${ev.cover_url ? `<img class="ev-cover" src="${esc(ev.cover_url)}" alt="" onerror="this.style.display='none'"/>` : ''}
            <div style="flex:1;min-width:0;">
              <div class="ev-title">🌸 ${esc(ev.title)}</div>
            </div>
          </div>

          <div class="tags-row">
            ${ev.is_registered ? `<span class="tag registered">✅ 您已報名</span>` : ''}
            <span class="tag ${esc(st.code)}">${esc(st.text)}</span>
            ${ev.has_survey ? `<span class="tag survey">📝 含調查項目</span>` : ''}
            <span class="tag">已報名 ${st.used || 0}</span>
            ${ev.capacity ? `<span class="tag">名額 ${ev.capacity}</span>` : ''}
          </div>

          <div class="ev-meta">
            時間：
            <span class="line">${esc(ev.start_date_zh)} ${esc(ev.start_time)}</span>
            <span class="line"> ~ ${esc(ev.end_date_zh)} ${esc(ev.end_time)}</span>
          </div>
          <div class="ev-meta">地點：${esc(ev.location || '-')}</div>
          ${ev.deadline_pretty ? `<div class="ev-meta">報名截止：${esc(ev.deadline_date_zh)} ${esc(ev.deadline_time)}</div>` : ''}
          ${ev.note ? `<div class="ev-note"><strong>備註：</strong>${esc(ev.note)}</div>` : ''}

          ${primaryButtonsHtml}

          <div class="btn-row" style="margin-top:10px;">
            <button type="button" class="btn blue sm" data-action="list" data-id="${esc(ev.event_id)}">📋 查看名單</button>
            <button type="button" class="btn orange sm" data-action="agenda" data-id="${esc(ev.event_id)}">📑 活動流程</button>
          </div>
        </article>
      `;
    }).join('');

    $main.innerHTML = cardsHtml;

    $main.querySelectorAll('[data-action]').forEach((btn) => {
      const act = btn.getAttribute('data-action');
      const eid = btn.getAttribute('data-id');
      btn.onclick = () => {
        if (act === 'quick-signup') promptQuickSignup(eid);
        else if (act === 'survey-signup') go('signup', { eventId: eid, signupMode: 'self' });
        else if (act === 'proxy') go('signup', { eventId: eid, signupMode: 'proxy' });
        else if (act === 'cancel-self') promptCancelRegistration(eid, state.userName);
        else if (act === 'list') go('list', { eventId: eid, force: true });
        else if (act === 'agenda') go('agenda', { eventId: eid, force: true });
      };
    });
  }

  /* ========================
   * 渲染：報名／調查表單頁（原 signup）
   * ======================== */
  function renderDynamicFieldHtml(f) {
    const fid = String(f.id || '').trim();
    if (!fid) return '';
    const label = f.label || fid;
    let type = (f.type || 'text').toLowerCase();
    if (type === 'vote') type = 'radio';
    if (type === 'vote_multi') type = 'checkbox';

    const reqBadge = f.required ? `<span class="field-req">（必${type === 'radio' || type === 'checkbox' ? '選' : '填'}）</span>` : '';
    const reqAttr = f.required ? 'required' : '';
    const placeholder = f.placeholder ? esc(f.placeholder) : '';
    const options = Array.isArray(f.options) ? f.options : [];
    const nameAttr = 'extra_' + fid;

    if (type === 'textarea') {
      const ml = typeof f.maxlength === 'number' ? `maxlength="${f.maxlength}"` : '';
      return `
        <div class="field">
          <label class="field-label">${esc(label)}${reqBadge}</label>
          <textarea name="${esc(nameAttr)}" ${reqAttr} ${ml} placeholder="${placeholder}"></textarea>
        </div>
      `;
    }

    if (type === 'number') {
      const min = typeof f.min === 'number' ? `min="${f.min}"` : '';
      const max = typeof f.max === 'number' ? `max="${f.max}"` : '';
      const step = (typeof f.step === 'number' || typeof f.step === 'string') ? `step="${esc(f.step)}"` : '';
      return `
        <div class="field">
          <label class="field-label">${esc(label)}${reqBadge}</label>
          <input type="number" name="${esc(nameAttr)}" ${reqAttr} ${min} ${max} ${step} placeholder="${placeholder}"/>
        </div>
      `;
    }

    if (type === 'select') {
      const optsHtml = options.map((opt) => {
        const val = typeof opt === 'string' ? opt : (opt.value || '');
        const txt = typeof opt === 'string' ? opt : (opt.text || val);
        return `<option value="${esc(val)}">${esc(txt)}</option>`;
      }).join('');
      return `
        <div class="field">
          <label class="field-label">${esc(label)}${reqBadge}</label>
          <select name="${esc(nameAttr)}" ${reqAttr}>
            <option value="">— 請選擇 —</option>
            ${optsHtml}
          </select>
        </div>
      `;
    }

    if (type === 'radio') {
      const optsHtml = options.map((opt) => {
        const val = typeof opt === 'string' ? opt : (opt.value || '');
        const txt = typeof opt === 'string' ? opt : (opt.text || val);
        return `
          <label class="option-pill">
            <input type="radio" name="${esc(nameAttr)}" value="${esc(val)}" ${reqAttr}/>
            <span>${esc(txt)}</span>
          </label>
        `;
      }).join('');
      return `
        <div class="field">
          <div class="field-label">${esc(label)}${reqBadge}</div>
          <div class="option-grid">${optsHtml}</div>
        </div>
      `;
    }

    if (type === 'checkbox') {
      if (options.length > 0) {
        const maxSel = typeof f.max_select === 'number' && f.max_select > 0 ? f.max_select : 0;
        const maxHint = maxSel ? `<span class="field-hint">（最多可選 ${maxSel} 項）</span>` : '';
        const optsHtml = options.map((opt) => {
          const val = typeof opt === 'string' ? opt : (opt.value || '');
          const txt = typeof opt === 'string' ? opt : (opt.text || val);
          return `
            <label class="option-pill">
              <input type="checkbox" name="${esc(nameAttr)}[]" value="${esc(val)}"/>
              <span>${esc(txt)}</span>
            </label>
          `;
        }).join('');
        return `
          <div class="field">
            <div class="field-label">${esc(label)}${reqBadge} ${maxHint}</div>
            <div class="option-grid" data-max-group="${esc(nameAttr)}" data-max="${maxSel}">${optsHtml}</div>
          </div>
        `;
      }
      return `
        <div class="field">
          <div class="field-label">${esc(label)}${reqBadge}</div>
          <div class="option-grid">
            <label class="option-pill">
              <input type="checkbox" name="${esc(nameAttr)}"/>
              <span>是</span>
            </label>
          </div>
        </div>
      `;
    }

    const ml = typeof f.maxlength === 'number' ? `maxlength="${f.maxlength}"` : '';
    return `
      <div class="field">
        <label class="field-label">${esc(label)}${reqBadge}</label>
        <input type="text" name="${esc(nameAttr)}" ${reqAttr} ${ml} placeholder="${placeholder}"/>
      </div>
    `;
  }

  function renderSignup() {
    const ev = findEvent(state.selectedEventId);
    if (!ev) {
      $main.innerHTML = `
        <div class="result-box error">
          <div class="result-title">找不到此活動</div>
          <div>活動可能已下架或代碼不正確。</div>
        </div>
        <button type="button" class="btn" id="btn-back-cat">回活動列表</button>
      `;
      document.getElementById('btn-back-cat').onclick = () => go('catalog');
      return;
    }

    // 報名完成結果頁
    if (state.signupResult) {
      const r = state.signupResult;
      $main.innerHTML = `
        <div class="result-box success">
          <div class="result-title">✅ 報名成功</div>
          <div>已成功新增 ${(r.added || []).length} 筆報名</div>
        </div>
        <div class="card">
          <div style="font-weight:700;margin-bottom:8px;">本次報名名單：</div>
          <ul style="margin:0;padding-left:22px;font-size:19px;">
            ${(r.added || []).map((n) => `<li style="margin:4px 0;">${esc(n)}</li>`).join('')}
          </ul>
          ${(r.skipped && r.skipped.length > 0) ? `
            <div style="margin-top:14px;color:var(--text-muted);font-size:16px;">
              以下姓名先前已報名，本次已略過：${esc(r.skipped.join('、'))}
            </div>
          ` : ''}
        </div>
        <div class="btn-stack">
          <button type="button" class="btn blue" id="res-list">📋 查看活動名單</button>
          <button type="button" class="btn green" id="res-home">🏠 回到我的活動</button>
          <button type="button" class="btn outline" id="res-cat">繼續看其他活動</button>
        </div>
      `;
      document.getElementById('res-list').onclick = () => go('list', { eventId: ev.event_id, force: true });
      document.getElementById('res-home').onclick = () => go('home');
      document.getElementById('res-cat').onclick = () => go('catalog');
      return;
    }

    const isSelf = state.signupMode === 'self';
    const fields = Array.isArray(ev.form_fields) ? ev.form_fields : [];

    $main.innerHTML = `
      <div class="card">
        <div class="ev-title">🌸 ${esc(ev.title)}</div>
        <div class="ev-meta" style="margin-top:8px;">
          時間：
          <span class="line">${esc(ev.start_date_zh)} ${esc(ev.start_time)}</span>
          <span class="line"> ~ ${esc(ev.end_date_zh)} ${esc(ev.end_time)}</span>
        </div>
        <div class="ev-meta">地點：${esc(ev.location || '-')}</div>
        ${ev.note ? `<div class="ev-note"><strong>備註：</strong>${esc(ev.note)}</div>` : ''}
      </div>

      <form id="signup-form" class="card" novalidate>
        ${isSelf ? `
          <div class="my-reg-box" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-top:0;">
            <span>已自動帶入您的姓名：<strong>${esc(state.userName)}</strong></span>
            <button type="button" class="btn outline sm" style="width:auto;min-height:36px;font-size:14px;padding:4px 10px;" id="btn-switch-proxy">改幫親友多人報名</button>
          </div>
          <div class="field">
            <label class="field-label" for="signup-names">報名姓名 <span class="field-req">（必填）</span></label>
            <input id="signup-names" type="text" name="user_names" value="${esc(state.userName)}" required/>
            <div class="field-hint">若要順便幫家人一起報，可直接用空白隔開加上姓名。</div>
          </div>
        ` : `
          <div class="field">
            <label class="field-label" for="signup-names">👥 親友姓名（可一次輸入多位）<span class="field-req">（必填）</span></label>
            <textarea id="signup-names" name="user_names" required placeholder="例如：張三 李四 王五&#10;可用空白、逗號、頓號或換行分隔多位姓名"></textarea>
            <div class="field-hint">每位會新增一筆資料，重複姓名系統會自動略過。</div>
            ${!ev.is_registered ? `
              <button type="button" class="btn outline-primary sm" style="width:auto;margin-top:8px;" id="btn-add-self">+ 也加入我自己（${esc(state.userName)}）</button>
            ` : ''}
          </div>
        `}

        ${fields.length > 0 ? `
          <div style="border-top:1.5px solid var(--border);margin:16px 0 14px;padding-top:14px;">
            <div style="font-size:19px;font-weight:800;margin-bottom:12px;color:var(--primary-dark);">📝 調查項目</div>
            ${fields.map(renderDynamicFieldHtml).join('')}
          </div>
        ` : ''}

        <div class="field">
          <label class="field-label" for="signup-remark">備註（選填）</label>
          <input id="signup-remark" type="text" name="remark" maxlength="60" placeholder="有需要補充的事項可填寫"/>
        </div>

        <div class="field">
          <label class="field-label" for="signup-phone">電話（選填）</label>
          <input id="signup-phone" type="tel" name="phone" inputmode="tel" autocomplete="tel" placeholder=""/>
        </div>

        <div id="signup-err" class="result-box error hidden" style="text-align:left;padding:12px 14px;font-size:16px;"></div>

        <button type="submit" class="btn green" id="btn-submit-signup">✅ 送出報名</button>
      </form>
    `;

    // 切換模式或加入自己
    const switchBtn = document.getElementById('btn-switch-proxy');
    if (switchBtn) {
      switchBtn.onclick = () => {
        state.signupMode = 'proxy';
        render();
      };
    }

    const addSelfBtn = document.getElementById('btn-add-self');
    if (addSelfBtn) {
      addSelfBtn.onclick = () => {
        const ta = document.getElementById('signup-names');
        const cur = ta.value.trim();
        if (!cur) ta.value = state.userName;
        else if (!cur.includes(state.userName)) ta.value = cur + '\n' + state.userName;
        ta.focus();
      };
    }

    // 多選上限即時防呆
    $main.querySelectorAll('[data-max-group]').forEach((box) => {
      const max = parseInt(box.getAttribute('data-max'), 10);
      if (!max || max <= 0) return;
      const checks = box.querySelectorAll('input[type="checkbox"]');
      checks.forEach((chk) => {
        chk.onchange = (e) => {
          const checkedCount = Array.from(checks).filter((c) => c.checked).length;
          if (checkedCount > max) {
            e.target.checked = false;
            showToast('此題最多可選 ' + max + ' 項');
          }
        };
      });
    });

    // 送出表單
    document.getElementById('signup-form').onsubmit = async (e) => {
      e.preventDefault();
      const form = e.target;
      const errBox = document.getElementById('signup-err');
      errBox.classList.add('hidden');

      const namesVal = String(form.elements['user_names'].value || '').trim();
      if (!namesVal) {
        errBox.textContent = '請輸入報名姓名';
        errBox.classList.remove('hidden');
        return;
      }

      // 收集動態欄位並前端驗證
      const extra = {};
      const missing = [];
      fields.forEach((f) => {
        const fid = String(f.id || '').trim();
        if (!fid) return;
        let type = (f.type || 'text').toLowerCase();
        if (type === 'vote') type = 'radio';
        if (type === 'vote_multi') type = 'checkbox';
        const nameAttr = 'extra_' + fid;
        const options = Array.isArray(f.options) ? f.options : [];

        let val;
        if (type === 'checkbox' && options.length > 0) {
          val = Array.from(form.querySelectorAll(`input[name="${CSS.escape(nameAttr + '[]')}"]:checked`))
            .map((el) => el.value);
        } else if (type === 'checkbox') {
          const el = form.querySelector(`input[name="${CSS.escape(nameAttr)}"]`);
          val = !!(el && el.checked);
        } else if (type === 'radio') {
          const el = form.querySelector(`input[name="${CSS.escape(nameAttr)}"]:checked`);
          val = el ? el.value : '';
        } else {
          const el = form.elements[nameAttr];
          val = el ? String(el.value || '').trim() : '';
        }

        if (f.required) {
          const isEmpty =
            (Array.isArray(val) && val.length === 0) ||
            (typeof val === 'string' && val.trim() === '') ||
            (type === 'checkbox' && options.length === 0 && val !== true);
          if (isEmpty) missing.push(f.label || fid);
        }

        if (type === 'checkbox' && options.length > 0 && typeof f.max_select === 'number' && f.max_select > 0) {
          if (val.length > f.max_select) {
            missing.push((f.label || fid) + ' 最多可選 ' + f.max_select + ' 項');
          }
        }

        extra[fid] = val;
      });

      if (missing.length > 0) {
        errBox.innerHTML = '<strong>請完成以下項目：</strong><br/>' + missing.map((m) => '• ' + esc(m)).join('<br/>');
        errBox.classList.remove('hidden');
        errBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }

      const submitBtn = document.getElementById('btn-submit-signup');
      submitBtn.disabled = true;
      submitBtn.textContent = '送出中…';

      try {
        const res = await apiPost({
          action: 'signup',
          event_id: ev.event_id,
          user_names: namesVal,
          phone: String(form.elements['phone'].value || '').trim(),
          remark: String(form.elements['remark'].value || '').trim(),
          extra
        });

        if (res.ok) {
          delete state.listCache[ev.event_id];
          state.signupResult = res;
          await loadBootstrap(true);
          render();
        } else {
          errBox.textContent = res.message || '報名失敗';
          errBox.classList.remove('hidden');
          submitBtn.disabled = false;
          submitBtn.textContent = '✅ 送出報名';
        }
      } catch (err) {
        errBox.textContent = '送出失敗：' + err.message;
        errBox.classList.remove('hidden');
        submitBtn.disabled = false;
        submitBtn.textContent = '✅ 送出報名';
      }
    };
  }

  /* ========================
   * 渲染：名單與 LINE 分享（原 list）
   * ======================== */
  function renderList() {
    const eid = state.selectedEventId;
    const data = state.listCache[eid];

    if (state.loading && !data) {
      $main.innerHTML = `<div class="loading-box"><div class="spinner"></div>正在載入報名名單…</div>`;
      return;
    }

    if (state.error || !data) {
      $main.innerHTML = `
        <div class="result-box error">
          <div class="result-title">讀取名單失敗</div>
          <div>${esc(state.error || '無法取得活動資料')}</div>
        </div>
        <button type="button" class="btn" id="btn-retry-list">重新載入</button>
      `;
      document.getElementById('btn-retry-list').onclick = () => loadListData(eid, true);
      return;
    }

    const ev = data.ev || {};
    const rows = data.rows || [];
    const total = data.total || 0;
    const drivingCount = data.driving_count || 0;
    const voteResults = data.vote_results || [];
    const st = data.status || { code: 'open', text: '可報名' };

    const myInList = rows.some((r) => String(r.user_name || '').replace(/\s*🚙$/, '').trim() === state.userName);

    const pollsHtml = voteResults.map((v) => `
      <div class="poll-card">
        <h4>📊 ${esc(v.label)}（總票數：${v.total}）</h4>
        ${(v.options || []).map((o) => `
          <div class="poll-row">
            <div class="poll-row-head">
              <span>${esc(o.text)}</span>
              <strong>${o.count} 人（${o.percent}%）</strong>
            </div>
            <div class="bar-wrap"><div class="bar-fill" style="width:${o.percent}%;"></div></div>
          </div>
        `).join('')}
        ${v.others ? `
          <div class="poll-row">
            <div class="poll-row-head">
              <span>其他（未列於選項）</span>
              <strong>${v.others.count} 人（${v.others.percent}%）</strong>
            </div>
            <div class="bar-wrap"><div class="bar-fill" style="width:${v.others.percent}%;background:#9E9E9E;"></div></div>
          </div>
        ` : ''}
      </div>
    `).join('');

    const rowsHtml = rows.length > 0
      ? rows.map((r, i) => `
        <div class="reg-item">
          <div class="reg-item-top">
            <div class="reg-name">${i + 1}. ${esc(r.user_name || '')}</div>
            <div class="reg-ts">${esc(r.ts || '')}</div>
          </div>
          ${r.extra_text ? `<div class="reg-sub">📝 ${esc(r.extra_text)}</div>` : ''}
          ${r.remark ? `<div class="reg-sub">💬 備註：${esc(r.remark)}</div>` : ''}
          ${r.phone ? `<div class="reg-sub">📞 ${esc(r.phone)}</div>` : ''}
        </div>
      `).join('')
      : `<div style="text-align:center;color:var(--text-muted);padding:16px 0;">目前尚無報名資料</div>`;

    $main.innerHTML = `
      <div class="card">
        <div class="ev-title">🌸 ${esc(ev.title)}</div>
        <div class="ev-meta" style="margin-top:8px;">
          時間：
          <span class="line">${esc(ev.start_date_zh)} ${esc(ev.start_time)}</span>
          <span class="line"> ~ ${esc(ev.end_date_zh)} ${esc(ev.end_time)}</span>
        </div>
        <div class="ev-meta">地點：${esc(ev.location || '-')}</div>
        ${ev.note ? `<div class="ev-note"><strong>備註：</strong>${esc(ev.note)}</div>` : ''}

        <div class="tags-row" style="margin-top:12px;">
          <span class="tag ${esc(st.code)}">${esc(st.text)}</span>
          <span class="tag">總人數：${total}</span>
          ${ev.capacity ? `<span class="tag">上限：${ev.capacity}</span>` : ''}
          ${drivingCount > 0 ? `<span class="tag open">🚙 共 ${drivingCount} 車</span>` : ''}
        </div>

        <div class="btn-row">
          <button type="button" class="btn orange sm" id="list-go-agenda">📑 活動流程 / 分工</button>
          ${st.code === 'open'
            ? `<button type="button" class="btn green sm" id="list-go-signup">${myInList ? '👥 幫親友報名' : (ev.has_survey ? '📝 我要報名' : '⚡ 一鍵報名')}</button>`
            : `<button type="button" class="btn outline sm" disabled>${esc(st.text)}</button>`
          }
        </div>
      </div>

      ${pollsHtml}

      <div class="card">
        <div style="font-weight:800;font-size:18px;margin-bottom:8px;">📲 分享與複製名單</div>
        <div class="btn-wrap">
          <button type="button" class="btn green sm" id="btn-line-clean">發佈到 LINE</button>
          <button type="button" class="btn green sm" id="btn-line-remark">LINE（含備註）</button>
          <button type="button" class="btn green sm" id="btn-line-poll">LINE（含調查）</button>
          <button type="button" class="btn blue sm" id="btn-copy-text">複製文字</button>
          <button type="button" class="btn outline sm" id="btn-copy-names">僅複製名字</button>
        </div>
      </div>

      <div class="card">
        <div style="font-weight:800;font-size:18px;margin-bottom:10px;">取消報名</div>
        ${myInList ? `
          <button type="button" class="btn outline-danger sm" style="margin-bottom:12px;" id="btn-cancel-me">✕ 取消我的報名（${esc(state.userName)}）</button>
        ` : ''}
        <form id="other-cancel-form">
          <div class="field" style="margin-bottom:8px;">
            <input type="text" name="user_name" placeholder="輸入欲取消的姓名（幫親友取消）" required/>
          </div>
          <div class="field" style="margin-bottom:10px;">
            <input type="text" name="reason" placeholder="取消原因（選填）"/>
          </div>
          <button type="submit" class="btn danger sm">確認取消指定姓名</button>
        </form>
      </div>

      <div class="card">
        <div style="font-weight:800;font-size:19px;margin-bottom:6px;">報名明細（共 ${rows.length} 筆）</div>
        ${rowsHtml}
      </div>
    `;

    document.getElementById('list-go-agenda').onclick = () => go('agenda', { eventId: eid, force: true });
    const listSignupBtn = document.getElementById('list-go-signup');
    if (listSignupBtn) {
      listSignupBtn.onclick = () => {
        if (myInList) go('signup', { eventId: eid, signupMode: 'proxy' });
        else if (ev.has_survey) go('signup', { eventId: eid, signupMode: 'self' });
        else promptQuickSignup(eid);
      };
    }

    document.getElementById('btn-line-clean').onclick = () => {
      const text = buildLINEText(data, { includeNote: false, includeRemark: false, includePoll: false });
      window.open('https://line.me/R/msg/text/?' + encodeURIComponent(text), '_blank');
    };
    document.getElementById('btn-line-remark').onclick = () => {
      const text = buildLINEText(data, { includeNote: true, includeRemark: true, includePoll: false });
      window.open('https://line.me/R/msg/text/?' + encodeURIComponent(text), '_blank');
    };
    document.getElementById('btn-line-poll').onclick = () => {
      const text = buildLINEText(data, { includeNote: false, includeRemark: false, includePoll: true });
      window.open('https://line.me/R/msg/text/?' + encodeURIComponent(text), '_blank');
    };
    document.getElementById('btn-copy-text').onclick = () => {
      const text = buildLINEText(data, { includeNote: false, includeRemark: false, includePoll: false });
      copyToClipboard(text, '✅ 已複製（乾淨格式），可直接貼到 LINE');
    };
    document.getElementById('btn-copy-names').onclick = () => {
      const names = rows.map((r) => String(r.user_name || '').trim()).filter(Boolean);
      if (!names.length) {
        showToast('目前沒有名單可以複製');
        return;
      }
      copyToClipboard(names.join(' '), '✅ 已複製所有姓名');
    };

    const cancelMeBtn = document.getElementById('btn-cancel-me');
    if (cancelMeBtn) {
      cancelMeBtn.onclick = () => {
        promptCancelRegistration(eid, state.userName, () => loadListData(eid, true));
      };
    }

    document.getElementById('other-cancel-form').onsubmit = async (e) => {
      e.preventDefault();
      const form = e.target;
      const targetName = String(form.elements['user_name'].value || '').trim();
      const reason = String(form.elements['reason'].value || '').trim();
      if (!targetName) return;

      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true;
      btn.textContent = '處理中…';
      try {
        const res = await apiPost({
          action: 'cancel',
          event_id: eid,
          user_name: targetName,
          reason
        });
        if (res.ok) {
          showToast('✅ 已取消 ' + res.user_name + ' 的報名');
          await loadBootstrap(true);
          await loadListData(eid, true);
        } else {
          showToast('❌ ' + (res.message || '找不到該姓名'), 3500);
          btn.disabled = false;
          btn.textContent = '確認取消指定姓名';
        }
      } catch (err) {
        showToast('❌ 取消失敗：' + err.message, 3500);
        btn.disabled = false;
        btn.textContent = '確認取消指定姓名';
      }
    };
  }

  /* ========================
   * 渲染：活動流程與人員安排（原 agenda）
   * ======================== */
  function renderAgenda() {
    const eid = state.selectedEventId;
    const data = state.agendaCache[eid];

    if (state.loading && !data) {
      $main.innerHTML = `<div class="loading-box"><div class="spinner"></div>正在載入活動流程…</div>`;
      return;
    }

    if (state.error || !data) {
      $main.innerHTML = `
        <div class="result-box error">
          <div class="result-title">讀取流程失敗</div>
          <div>${esc(state.error || '無法取得活動資料')}</div>
        </div>
        <button type="button" class="btn" id="btn-retry-agenda">重新載入</button>
      `;
      document.getElementById('btn-retry-agenda').onclick = () => loadAgendaData(eid, true);
      return;
    }

    const ev = data.ev || {};
    const agenda = data.agenda || { flows: [], staffs: [] };
    const flows = agenda.flows || [];
    const staffs = agenda.staffs || [];

    if (!state.agendaEdit) {
      $main.innerHTML = `
        <div class="card">
          <div class="ev-title">🌸 ${esc(ev.title)}</div>
          <div class="ev-meta" style="margin-top:8px;">
            時間：${esc(ev.start_date_zh)} ${esc(ev.start_time)} ~ ${esc(ev.end_date_zh)} ${esc(ev.end_time)}
          </div>
          <div class="ev-meta">地點：${esc(ev.location || '-')}</div>
          ${ev.note ? `<div class="ev-note"><strong>備註：</strong>${esc(ev.note)}</div>` : ''}
        </div>

        <div class="card">
          <h3 style="margin:0 0 10px;">活動流程</h3>
          <table class="agenda-table">
            <thead><tr><th>時間</th><th>內容</th></tr></thead>
            <tbody>
              ${flows.length > 0
                ? flows.map((f) => `<tr><td class="time-col">${esc(f.time)}</td><td>${esc(f.title)}</td></tr>`).join('')
                : `<tr><td colspan="2" style="color:var(--text-muted);text-align:center;">（尚未設定流程）</td></tr>`
              }
            </tbody>
          </table>
        </div>

        <div class="card">
          <h3 style="margin:0 0 10px;">人員安排</h3>
          <table class="agenda-table">
            <thead><tr><th>職責</th><th>人員</th></tr></thead>
            <tbody>
              ${staffs.length > 0
                ? staffs.map((s) => `<tr><td style="font-weight:700;">${esc(s.title)}</td><td>${esc(s.person)}</td></tr>`).join('')
                : `<tr><td colspan="2" style="color:var(--text-muted);text-align:center;">（尚未設定人員）</td></tr>`
              }
            </tbody>
          </table>
        </div>

        <div class="btn-row">
          <button type="button" class="btn sm" id="btn-agenda-edit">✏️ 編輯流程與人員</button>
          <button type="button" class="btn blue sm" id="btn-agenda-list">📋 查看名單</button>
        </div>
      `;

      document.getElementById('btn-agenda-edit').onclick = () => {
        state.agendaEdit = true;
        render();
      };
      document.getElementById('btn-agenda-list').onclick = () => go('list', { eventId: eid });
      return;
    }

    const flowText = flows.map((f) => (String(f.time || '') + ' ' + String(f.title || '')).trim()).join('\n');
    const staffText = staffs.map((s) => (String(s.title || '') + '：' + String(s.person || '')).trim()).join('\n');

    $main.innerHTML = `
      <form id="agenda-form" class="card">
        <h3 style="margin:0 0 14px;">✏️ 編輯活動流程 / 人員安排</h3>

        <div class="field">
          <label class="field-label" for="flow-text">活動流程</label>
          <textarea id="flow-text" name="flow_text" style="min-height:150px;">${esc(flowText)}</textarea>
          <div class="field-hint">每行一筆，例如：8:00~9:00 整理佛堂&amp;供品</div>
        </div>

        <div class="field">
          <label class="field-label" for="staff-text">人員安排</label>
          <textarea id="staff-text" name="staff_text" style="min-height:150px;">${esc(staffText)}</textarea>
          <div class="field-hint">每行一筆，例如：總操持：林麗娟講師</div>
        </div>

        <div class="field">
          <label class="field-label" for="agenda-pwd">編輯密碼 <span class="field-req">（必填）</span></label>
          <input id="agenda-pwd" type="password" name="password" required placeholder="請輸入管理密碼"/>
        </div>

        <div class="btn-row">
          <button type="button" class="btn outline sm" id="btn-agenda-cancel">取消</button>
          <button type="submit" class="btn green sm" id="btn-agenda-save">💾 儲存變更</button>
        </div>
      </form>
    `;

    document.getElementById('btn-agenda-cancel').onclick = () => {
      state.agendaEdit = false;
      render();
    };

    document.getElementById('agenda-form').onsubmit = async (e) => {
      e.preventDefault();
      const form = e.target;
      const saveBtn = document.getElementById('btn-agenda-save');
      saveBtn.disabled = true;
      saveBtn.textContent = '儲存中…';

      try {
        const res = await apiPost({
          action: 'agenda_save',
          event_id: eid,
          password: String(form.elements['password'].value || ''),
          flow_text: String(form.elements['flow_text'].value || ''),
          staff_text: String(form.elements['staff_text'].value || '')
        });
        if (res.ok) {
          state.agendaCache[eid] = { ...data, agenda: res.agenda };
          state.agendaEdit = false;
          showToast('✅ 活動流程與人員安排已儲存');
          render();
        } else {
          showToast('❌ ' + (res.message || '儲存失敗'), 3500);
          saveBtn.disabled = false;
          saveBtn.textContent = '💾 儲存變更';
        }
      } catch (err) {
        showToast('❌ 儲存失敗：' + err.message, 3500);
        saveBtn.disabled = false;
        saveBtn.textContent = '💾 儲存變更';
      }
    };
  }

  /* ========================
   * 渲染：佛堂行事曆分頁（獨立清單）
   * ======================== */
  function renderCalendar() {
    if (state.calendarLoading && state.calendarItems.length === 0) {
      $main.innerHTML = `<div class="loading-box"><div class="spinner"></div>正在讀取定德佛堂行事曆（未來 90 天）…</div>`;
      return;
    }

    if (state.calendarError) {
      $main.innerHTML = `
        <div class="result-box error">
          <div class="result-title">讀取行事曆失敗</div>
          <div style="margin-top:6px;">${esc(state.calendarError)}</div>
        </div>
        <div class="btn-stack">
          <button type="button" class="btn" id="btn-retry-cal">重新載入</button>
          ${state.calendarEmbedUrl ? `<a class="btn outline" href="${esc(state.calendarEmbedUrl)}" target="_blank" rel="noopener">📆 先直接開啟 Google 月曆檢視</a>` : ''}
        </div>
      `;
      document.getElementById('btn-retry-cal').onclick = () => loadCalendarData(true, true);
      return;
    }

    const months = [];
    state.calendarItems.forEach((it) => {
      if (it.month_key && !months.includes(it.month_key)) months.push(it.month_key);
    });
    if (state.calendarMonthFilter !== 'ALL' && !months.includes(state.calendarMonthFilter)) {
      state.calendarMonthFilter = 'ALL';
    }

    function buildCalendarCardsHtml() {
      const kw = state.calendarSearch.trim().toLowerCase();
      const filtered = state.calendarItems.filter((it) => {
        if (state.calendarMonthFilter !== 'ALL' && it.month_key !== state.calendarMonthFilter) return false;
        if (kw) {
          const hay = `${it.title} ${it.location} ${it.description}`.toLowerCase();
          if (!hay.includes(kw)) return false;
        }
        return true;
      });

      if (filtered.length === 0) {
        return `
          <div class="empty-state">
            <div class="empty-emoji">🔍</div>
            <div style="font-size:19px;font-weight:700;color:var(--text);">找不到符合條件的行事曆行程</div>
          </div>
        `;
      }

      return filtered.map((item) => `
          <article class="card card-cal-item ${item.is_registered ? 'is-joined' : ''}">
            <div class="ev-title">📅 ${esc(item.title)}</div>

            <div class="tags-row">
              ${item.is_registered ? `<span class="tag registered">✅ 已加入提醒與名單</span>` : ''}
              ${getCountdownTagHtml(item.start_ts, item.end_ts)}
              ${item.all_day ? `<span class="tag cal-badge">全天</span>` : ''}
              <span class="tag">👥 已有 ${item.count || 0} 人參加</span>
            </div>

            <div class="ev-meta">時間：${esc(formatCalTimeLine(item))}</div>
            ${item.location ? `<div class="ev-meta">地點：${esc(item.location)}</div>` : ''}
            ${item.description && item.description !== item.title ? `<div class="ev-note">${esc(item.description)}</div>` : ''}

            ${item.is_registered ? `
              <div class="btn-row">
                <button type="button" class="btn teal sm" data-cal-act="remind" data-cid="${esc(item.cal_event_id)}">⏰ 加手機日曆</button>
                <button type="button" class="btn outline-danger sm" data-cal-act="cancel" data-cid="${esc(item.cal_event_id)}">✕ 取消參加</button>
              </div>
            ` : `
              <div class="btn-stack" style="margin-top:10px;">
                <button type="button" class="btn green" data-cal-act="join" data-cid="${esc(item.cal_event_id)}">📌 我要參加 / 加入提醒（${esc(state.userName)}）</button>
              </div>
            `}

            <div class="btn-row" style="margin-top:8px;">
              <button type="button" class="btn blue sm" data-cal-act="parts" data-cid="${esc(item.cal_event_id)}">👥 參加名單（${item.count || 0}） / 幫親友加</button>
              ${!item.is_registered
                ? `<button type="button" class="btn outline-teal sm" data-cal-act="remind" data-cid="${esc(item.cal_event_id)}">⏰ 僅加手機日曆</button>`
                : `<div></div>`
              }
            </div>
          </article>
        `).join('');
    }

    function bindCalendarCardActions(container) {
      container.querySelectorAll('[data-cal-act]').forEach((btn) => {
        const act = btn.getAttribute('data-cal-act');
        const cid = btn.getAttribute('data-cid');
        btn.onclick = () => {
          const item = findCalItem(cid);
          if (act === 'join') promptCalSignup(cid);
          else if (act === 'cancel') promptCalCancel(cid, state.userName, () => render());
          else if (act === 'parts') openCalParticipantsModal(cid);
          else if (act === 'remind' && item) openCalendarReminderModal(item);
        };
      });
    }

    const pillsHtml = [
      `<button type="button" class="pill-btn ${state.calendarMonthFilter === 'ALL' ? 'active' : ''}" data-month="ALL">全部（${state.calendarItems.length}）</button>`,
      ...months.map((m) => {
        const cnt = state.calendarItems.filter((x) => x.month_key === m).length;
        return `<button type="button" class="pill-btn ${state.calendarMonthFilter === m ? 'active' : ''}" data-month="${esc(m)}">${esc(m)}（${cnt}）</button>`;
      })
    ].join('');

    $main.innerHTML = `
      <div class="cal-toolbar">
        <div class="field" style="margin-bottom:10px;">
          <input id="cal-search-input" type="text" value="${esc(state.calendarSearch)}" placeholder="🔍 搜尋行程（例如：法會、班會、義工）"/>
        </div>
        <div class="filter-pills">${pillsHtml}</div>
        <div class="cal-sub-links">
          ${state.calendarEmbedUrl ? `<a href="${esc(state.calendarEmbedUrl)}" target="_blank" rel="noopener">📆 Google 月曆檢視</a>` : ''}
          ${state.calendarIcsUrl ? `<a href="${esc(state.calendarIcsUrl)}" target="_blank" rel="noopener">📥 訂閱整份日曆 (.ics)</a>` : ''}
        </div>
      </div>

      <div id="cal-cards-container">${buildCalendarCardsHtml()}</div>
    `;

    const cardsContainer = document.getElementById('cal-cards-container');
    bindCalendarCardActions(cardsContainer);

    const searchInput = document.getElementById('cal-search-input');
    let composing = false;
    searchInput.addEventListener('compositionstart', () => { composing = true; });
    searchInput.addEventListener('compositionend', (e) => {
      composing = false;
      state.calendarSearch = e.target.value;
      cardsContainer.innerHTML = buildCalendarCardsHtml();
      bindCalendarCardActions(cardsContainer);
    });
    searchInput.addEventListener('input', (e) => {
      if (composing) return;
      state.calendarSearch = e.target.value;
      cardsContainer.innerHTML = buildCalendarCardsHtml();
      bindCalendarCardActions(cardsContainer);
    });

    $main.querySelectorAll('[data-month]').forEach((btn) => {
      btn.onclick = () => {
        state.calendarMonthFilter = btn.getAttribute('data-month');
        render();
      };
    });
  }

  /* ========================
   * 主渲染分派
   * ======================== */
  function render() {
    renderChrome();
    switch (state.view) {
      case 'onboarding': renderOnboarding(); break;
      case 'home':       renderHome(); break;
      case 'catalog':    renderCatalog(); break;
      case 'calendar':   renderCalendar(); break;
      case 'signup':     renderSignup(); break;
      case 'list':       renderList(); break;
      case 'agenda':     renderAgenda(); break;
      default:           renderHome(); break;
    }
  }

  /* ========================
   * 深層連結處理（從 LINE 點進來指定活動）
   * ======================== */
  function captureDeepLinkFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const eid = (params.get('event_id') || '').trim();
    const view = (params.get('view') || params.get('page') || '').trim().toLowerCase();
    if (!eid && !view) return;
    state.pendingDeepLink = { view, eventId: eid };
  }

  function applyPendingDeepLink() {
    const dl = state.pendingDeepLink;
    if (!dl) return;
    state.pendingDeepLink = null;

    if (dl.eventId) {
      const ev = findEvent(dl.eventId);
      if (dl.view === 'list') {
        go('list', { eventId: dl.eventId, force: true });
      } else if (dl.view === 'agenda') {
        go('agenda', { eventId: dl.eventId, force: true });
      } else if (dl.view === 'signup' || !dl.view) {
        if (ev && !ev.is_registered && !ev.has_survey && ev.status && ev.status.code === 'open') {
          go('catalog');
          setTimeout(() => promptQuickSignup(dl.eventId), 150);
        } else {
          go('signup', { eventId: dl.eventId, signupMode: (ev && ev.is_registered) ? 'proxy' : 'self' });
        }
      }
    } else if (dl.view === 'catalog') {
      go('catalog');
    } else if (dl.view === 'calendar') {
      go('calendar');
    }
  }

  /* ========================
   * 啟動初始化
   * ======================== */
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredPrompt = e;
    if (state.view === 'home') render();
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  async function init() {
    captureDeepLinkFromUrl();

    if (!state.userName) {
      state.view = 'onboarding';
      render();
      return;
    }

    state.view = 'home';
    await loadBootstrap(false);
    applyPendingDeepLink();
  }

  init();
})();
