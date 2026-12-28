(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.DocumentDemo = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  var statusModel = typeof module === 'object' && module.exports ? require('./status.js') : window.DocumentStatus;
  var STORAGE_KEY = 'kmu-document-delivery-demo-v1';
  var SESSION_TIMEOUT_MS = 600000;
  var STAFF_SESSION_TIMEOUT_MS = 28800000;
  var REASONS = ['缺少發文日期', '缺少已用印信章', '缺少監印章', '缺少校對章', '補蓋決行章', '其它'];
  var STATUS = { DELIVERED: 'P', RECEIVED: 'R', REJECTED: 'B', ARCHIVED: 'A' };
  var STAFF_EMPLOYEE_NUMBERS = ['1107054', '1115034'];

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function nowText() {
    return new Intl.DateTimeFormat('zh-TW', {
      timeZone: 'Asia/Taipei',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    }).format(new Date()).replace(/\//g, '-');
  }

  function newId(prefix) {
    return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function normalizeDocumentNumber(value) {
    var text = String(value == null ? '' : value).trim().replace(/\s+/g, ' ').toUpperCase();
    if (!text) throw new Error('請輸入文號。');
    if (text.length > 100) throw new Error('文號不可超過 100 個字元。');
    return text;
  }

  function buildDocumentNumber(year, typeCode, serial) {
    var code = String(typeCode);
    var serialWidth = code.length === 3 ? 4 : 5;
    return String(year).padStart(3, '0') + code.padStart(code.length === 3 ? 3 : 2, '0') +
      String(serial).padStart(serialWidth, '0');
  }

  function normalizeIndexDocumentNumber(value) {
    var text = String(value == null ? '' : value).trim();
    if (!/^\d{10}$/.test(text)) throw new Error('請輸入完整 10 碼文號。');
    return text;
  }

  function normalizeAssignee(value) {
    var text = String(value == null ? '' : value).trim();
    if (!/^\d{7}$/.test(text)) throw new Error('請輸入7碼職號，例如：1115034。');
    return text;
  }

  function formatCountdown(seconds) {
    var total = Math.max(0, Math.floor(Number(seconds) || 0));
    var hours = Math.floor(total / 3600);
    var minutes = Math.floor((total % 3600) / 60);
    var remainder = total % 60;
    var mmss = String(minutes).padStart(2, '0') + ':' + String(remainder).padStart(2, '0');
    return hours > 0 ? hours + ':' + mmss : mmss;
  }

  function canSwitchRole(employeeNumber) {
    return !String(employeeNumber || '').trim();
  }

  function canAccessStaff(roleName, employeeNumber) {
    return roleName === 'staff' && STAFF_EMPLOYEE_NUMBERS.indexOf(String(employeeNumber || '').trim()) >= 0;
  }

  function allowedPanels(roleName, employeeNumber) {
    if (!String(employeeNumber || '').trim()) return ['deliver'];
    return canAccessStaff(roleName, employeeNumber)
      ? ['deliver', 'query', 'manage', 'history']
      : ['query'];
  }

  function mutationErrorMessage(error) {
    var code = error && error.code ? String(error.code) : '';
    if (code.indexOf('permission-denied') >= 0 ||
        String(error && error.message || '').indexOf('Missing or insufficient permissions') >= 0) {
      return '請勿更改收發文狀態，您沒有執行此操作的權限。';
    }
    return firebaseErrorMessage(error);
  }

  function nextStatus(fromStatus, action) { return statusModel.next(fromStatus, action); }

  function statusLabel(status) { return statusModel.label(status); }
  function statusClass(status) { return statusModel.className(status); }

  function validateRejectionReason(category, detail) {
    var selected = String(category || '').trim();
    var extra = String(detail || '').trim();
    if (REASONS.indexOf(selected) < 0) throw new Error('請選擇有效的退文原因。');
    if (selected === '其它') {
      if (!extra) throw new Error('請填寫其它退文原因。');
      if (extra.length > 200) throw new Error('其它原因不可超過 200 個字元。');
      return '其它：' + extra;
    }
    return selected;
  }

  // Confidentiality is independent of the document status and restricted to staff.
  function hasConfidentialMarker(state, number, staffAccess) {
    return Boolean(staffAccess && state.confidentialReady && state.confidential && state.confidential[number] === true);
  }

  function emptyState() {
    return { version: 1, documents: [], history: [] };
  }

  function addHistory(state, document, action, oldStatus, actor, reason) {
    state.history.push({
      id: newId('HIS'), documentId: document.id, documentNumber: document.documentNumber,
      action: action, oldStatus: oldStatus || '', newStatus: document.status,
      occurredAt: document.updatedAt, actor: actor, reason: reason || ''
    });
  }

  function deliver(inputState, number, actor) {
    var state = clone(inputState);
    var normalized = normalizeDocumentNumber(number);
    var document = state.documents.find(function (item) { return item.index === normalized; });
    var time = nowText();
    if (!document) {
      document = {
        id: newId('DOC'), documentNumber: normalized, index: normalized,
        status: nextStatus('', 'DELIVER'), firstDeliveredAt: time,
        lastDeliveredAt: time, updatedAt: time, latestRejectionReason: ''
      };
      state.documents.push(document);
      addHistory(state, document, '首次送達', '', actor);
      return state;
    }
    if (statusModel.normalize(document.status) !== STATUS.REJECTED) {
      throw new Error('此文號已登錄，目前狀態為「' + document.status + '」。');
    }
    var oldStatus = statusModel.normalize(document.status);
    document.status = nextStatus(oldStatus, 'REDELIVER');
    document.lastDeliveredAt = time;
    document.updatedAt = time;
    addHistory(state, document, '重新送達', oldStatus, actor);
    return state;
  }

  function registerReceived(inputState, number, assignee) {
    var state = clone(inputState);
    var normalized = normalizeIndexDocumentNumber(number);
    var handler = normalizeAssignee(assignee);
    var document = state.documents.find(function (item) { return item.index === normalized; });
    var time = nowText();
    if (document && statusModel.normalize(document.status) !== STATUS.DELIVERED && statusModel.normalize(document.status) !== STATUS.REJECTED) {
      throw new Error('此文號已登錄，目前狀態為「' + document.status + '」。');
    }
    if (!document) {
      document = {
        id: newId('DOC'), documentNumber: normalized, index: normalized,
        status: STATUS.RECEIVED, firstDeliveredAt: time, lastDeliveredAt: time,
        updatedAt: time, receivedAt: time, returnCount: 0, latestRejectionReason: '', assignee: handler
      };
      state.documents.push(document);
      addHistory(state, document, '承辦人收文', '', handler);
      return state;
    }
    var oldStatus = statusModel.normalize(document.status);
    document.status = nextStatus(oldStatus, 'RECEIVE');
    document.updatedAt = time;
    document.assignee = handler;
    document.receivedAt = time;
    addHistory(
      state,
      document,
      oldStatus === STATUS.REJECTED ? '承辦人重新收文' : '承辦人收文',
      oldStatus,
      handler
    );
    return state;
  }

  function manage(inputState, documentId, action, category, detail, actor) {
    var state = clone(inputState);
    var document = state.documents.find(function (item) { return item.id === documentId; });
    if (!document) throw new Error('查無此案件。');
    var oldStatus = statusModel.normalize(document.status);
    var reason = action === 'REJECT' ? validateRejectionReason(category, detail) : '';
    document.status = nextStatus(oldStatus, action);
    document.updatedAt = nowText();
    if (action === 'RECEIVE') document.receivedAt = document.updatedAt;
    if (action === 'ARCHIVE') document.archivedAt = document.updatedAt;
    if (reason) {
      document.returnCount = Number(document.returnCount || 0) + 1;
      document.lastReturnDate = document.updatedAt;
      document.latestRejectionReason = reason;
      document.latestRejectionActor = normalizeAssignee(actor);
    }
    var labels = { RECEIVE: '確認收件', REJECT: '退文', ARCHIVE: '歸檔' };
    addHistory(state, document, labels[action], oldStatus, actor, reason);
    return state;
  }

  function seedState() {
    var state = emptyState();
    state = deliver(state, '測試秘字第115000001號', '一般測試人員');
    state = deliver(state, '測試秘字第115000002號', '一般測試人員');
    state = manage(state, state.documents[1].id, 'RECEIVE', '', '', '7654321');
    state = manage(state, state.documents[1].id, 'REJECT', '缺少校對章', '', '7654321');
    return state;
  }

  function filterAndSortPendingCases(documents, query) {
    var normalizedQuery = String(query || '').trim();
    var records = (documents || []).filter(function (item) {
      return statusModel.normalize(item.status) === STATUS.RECEIVED;
    });
    if (normalizedQuery) {
      records = records.filter(function (item) {
        return String(item.documentNumber || '').indexOf(normalizedQuery) >= 0;
      });
    }
    return records.slice().sort(function (left, right) {
      return String(right.updatedAt).localeCompare(String(left.updatedAt));
    });
  }

  function groupHistoryByDocument(events) {
    var groups = {};
    var flowLabels = {
      '承辦人收文': '已收文',
      '退文': '已退文',
      '承辦人重新收文': '重新收文',
      '歸檔': '已歸檔',
      '確認收件': '已收文'
    };
    (events || []).forEach(function (event, index) {
      var number = String(event.documentNumber || '');
      if (!groups[number]) groups[number] = [];
      var copy = Object.assign({ _order: index }, event);
      groups[number].push(copy);
    });
    return Object.keys(groups).map(function (number) {
      var ordered = groups[number].slice().sort(function (left, right) {
        var leftTime = Number(left.occurredAtMillis);
        var rightTime = Number(right.occurredAtMillis);
        if (isNaN(leftTime) || isNaN(rightTime)) return left._order - right._order;
        return leftTime - rightTime;
      });
      return {
        documentNumber: number,
        firstAt: ordered[0].occurredAt || '—',
        lastAt: ordered[ordered.length - 1].occurredAt || '—',
        lastAtMillis: Number(ordered[ordered.length - 1].occurredAtMillis) || 0,
        flow: ordered.map(function (event) {
          return flowLabels[event.action] || event.newStatus || event.action || '—';
        }),
        reasons: ordered.filter(function (event) { return event.reason; })
          .map(function (event) { return event.reason; }),
        actors: ordered.map(function (event) { return event.actor || '—'; }),
        events: ordered
      };
    }).sort(function (left, right) {
      return right.lastAtMillis - left.lastAtMillis;
    });
  }

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    SESSION_TIMEOUT_MS: SESSION_TIMEOUT_MS,
    STAFF_SESSION_TIMEOUT_MS: STAFF_SESSION_TIMEOUT_MS,
    REASONS: REASONS,
    STATUS: STATUS,
    emptyState: emptyState,
    hasConfidentialMarker: hasConfidentialMarker,
    statusLabel: statusLabel,
    statusClass: statusClass,
    shouldReceiveFromMatrix: shouldReceiveFromMatrix,
    normalizeDocumentNumber: normalizeDocumentNumber,
    buildDocumentNumber: buildDocumentNumber,
    normalizeIndexDocumentNumber: normalizeIndexDocumentNumber,
    formatCountdown: formatCountdown,
    canSwitchRole: canSwitchRole,
    canAccessStaff: canAccessStaff,
    allowedPanels: allowedPanels,
    mutationErrorMessage: mutationErrorMessage,
    nextStatus: nextStatus,
    validateRejectionReason: validateRejectionReason,
    deliver: deliver,
    registerReceived: registerReceived,
    manage: manage,
    seedState: seedState,
    groupHistoryByDocument: groupHistoryByDocument,
    filterAndSortPendingCases: filterAndSortPendingCases
  };

  if (typeof document === 'undefined') return api;

  var state = emptyState();
  var role = 'general';
  var manageSearchQuery = '';
  var selectedRejectId = '';
  var inputMode = 'graphic';
  var indexType = 'draft';
  var currentAssignee = '';
  var sessionTimer = null;
  var sessionInterval = null;
  var sessionDeadline = 0;
  var firebaseStore = null;
  var unsubscribeFirebase = null;
  var lastReceivedNumber = '';
  var byId = function (id) { return document.getElementById(id); };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }



  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function notify(message, error) {
    var box = byId('toast');
    box.textContent = message;
    box.classList.toggle('error', Boolean(error));
    box.classList.add('show');
    window.setTimeout(function () { box.classList.remove('show'); }, 3600);
  }

  function setConnectionStatus(stateName, text) {
    var status = byId('connection-status');
    status.dataset.state = stateName;
    status.textContent = text;
  }

  function firebaseErrorMessage(error) {
    var code = error && error.code ? String(error.code) : '';
    if (code.indexOf('auth/operation-not-allowed') >= 0) {
      return 'Firebase 尚未啟用匿名登入，請先在 Authentication 開啟 Anonymous。';
    }
    if (code.indexOf('permission-denied') >= 0) {
      return 'Firestore 權限不足，請確認資料庫與安全規則已部署。';
    }
    if (code.indexOf('unavailable') >= 0) {
      return 'Firebase 目前無法連線，資料尚未同步。';
    }
    if (code.indexOf('failed-precondition') >= 0) {
      return 'Firestore 缺少必要索引，請部署 firestore.indexes.json 或依主控台連結建立索引。';
    }
    return error && error.message ? error.message : 'Firebase 操作失敗。';
  }

  function recordCard(record) {
    var headers = ['文號', '目前狀態', '登錄時間', '登錄職號', '最後更新', '最近退文原因', '退文人員職號', '退文次數', '最近退文日期', '收文日期', '歸檔日期'];
    var values = [
      record.documentNumber,
      statusLabel(record.status),
      record.createdAt || '—',
      record.assignee || '—',
      record.updatedAt || '—',
      record.latestRejectionReason || '—',
      record.latestRejectionActor || '—',
      record.returnCount || 0, record.lastReturnDate || '—', record.receivedAt || '—', record.archivedAt || '—'
    ];
    var wrap = el('div', 'history-list');
    var table = el('table', 'history-table');
    var head = el('thead');
    var headRow = el('tr');
    headers.forEach(function (header) {
      headRow.appendChild(el('th', '', header));
    });
    head.appendChild(headRow);
    table.appendChild(head);
    var body = el('tbody');
    var row = el('tr');
    values.forEach(function (value, index) {
      var cell = el('td', '', value);
      cell.dataset.label = headers[index];
      if (index === 1) {
        cell.textContent = '';
        var badge = el('strong', 'badge', value);
        badge.dataset.status = statusModel.normalize(record.status);
        cell.appendChild(badge);
      }
      row.appendChild(cell);
    });
    body.appendChild(row);
    table.appendChild(body);
    wrap.appendChild(table);
    if (canAccessStaff(role, currentAssignee) && ['P', 'B'].indexOf(statusModel.normalize(record.status)) >= 0) {
      wrap.appendChild(actionButton('收文', 'primary', async function () {
        try { await runRegisterReceived(record.documentNumber); }
        catch (error) { notify(mutationErrorMessage(error), true); }
      }));
    }
    if (canAccessStaff(role, currentAssignee)) {
      var confidentialActions = el('div', 'confidential-actions');
      if (state.confidentialReady) {
        var marked = hasConfidentialMarker(state, record.documentNumber, true);
        if (marked) confidentialActions.appendChild(el('strong', 'confidential-label', '密｜密件'));
        var toggle = actionButton(marked ? '取消密件標記' : '標記為密件', 'secondary confidential-toggle', async function () {
          toggle.disabled = true;
          try {
            await firebaseStore.setConfidential(record.documentNumber, currentAssignee, !marked);
            notify(marked ? '已取消密件標記。' : '已標記為密件。');
          } catch (error) { notify(firebaseErrorMessage(error), true); }
          finally { toggle.disabled = false; }
        });
        confidentialActions.appendChild(toggle);
      } else {
        confidentialActions.appendChild(el('small', '', '密件註記尚未同步'));
      }
      wrap.appendChild(confidentialActions);
    }
    return wrap;
  }

  function clampIndexPage(value) {
    var parsed = parseInt(value, 10);
    if (isNaN(parsed)) return 0;
    return Math.max(0, Math.min(999, parsed));
  }

  function findDocument(number) {
    return state.documents.find(function (item) { return item.documentNumber === number; });
  }

  function shouldReceiveFromMatrix(record, isStaff) {
    return !record || (isStaff && statusModel.normalize(record.status) === STATUS.REJECTED);
  }

  function indexStatusClass(number) {
    var record = findDocument(number);
    return statusClass(record ? record.status : 'P');
  }

  function renderMatrix() {
    var body = byId('document-matrix');
    if (!body) return;
    clear(body);
    var year = byId('index-year').value;
    var page = clampIndexPage(byId('index-page').value);
    var typeCode = indexType === 'draft' ? '11' : '00';
    var start = page * 100;
    var end = start + 99;
    byId('index-page').value = page;
    byId('index-prev').disabled = page === 0;
    byId('index-next').disabled = page === 999;
    byId('index-range').textContent =
      buildDocumentNumber(year, typeCode, start) + '–' + buildDocumentNumber(year, typeCode, end);
    byId('index-draft').classList.toggle('active', indexType === 'draft');
    byId('index-draft').setAttribute('aria-pressed', String(indexType === 'draft'));
    byId('index-receive').classList.toggle('active', indexType === 'receive');
    byId('index-receive').setAttribute('aria-pressed', String(indexType === 'receive'));
    for (var serial = start; serial <= end; serial += 1) {
      var number = buildDocumentNumber(year, typeCode, serial);
      var button = el('button', 'document-cell ' + indexStatusClass(number), number);
      button.type = 'button';
      button.dataset.documentNumber = number;
      var record = findDocument(number);
      button.title = number + '｜' + statusLabel(record ? record.status : 'P') + (record && record.latestRejectionReason ? '｜最近退文：' + record.latestRejectionReason + '｜' + (record.lastReturnDate || '') : '');
      if (hasConfidentialMarker(state, number, canAccessStaff(role, currentAssignee))) {
        var marker = el('span', 'confidential-marker', '密');
        marker.setAttribute('aria-hidden', 'true');
        button.appendChild(marker);
        button.title += '｜密件';
      }
      button.setAttribute('aria-label', button.title);
      body.appendChild(button);
    }
  }

  function renderInputMode() {
    var graphic = inputMode === 'graphic';
    byId('graphic-receive').hidden = !graphic;
    byId('manual-receive').hidden = graphic;
    byId('input-mode-graphic').classList.toggle('active', graphic);
    byId('input-mode-graphic').setAttribute('aria-pressed', String(graphic));
    byId('input-mode-manual').classList.toggle('active', !graphic);
    byId('input-mode-manual').setAttribute('aria-pressed', String(!graphic));
  }

  function renderAssigneeSession() {
    var loggedIn = Boolean(currentAssignee);
    byId('assignee-login-panel').hidden = loggedIn;
    byId('assignee-session').hidden = !loggedIn;
    byId('current-assignee').textContent = currentAssignee;
  }

  function updateSessionCountdown() {
    if (!currentAssignee) return;
    var seconds = Math.max(0, Math.ceil((sessionDeadline - Date.now()) / 1000));
    byId('session-countdown').textContent = '自動登出倒數 ' + formatCountdown(seconds);
  }

  async function logoutAssignee(isAutomatic) {
    var wasStaff = STAFF_EMPLOYEE_NUMBERS.indexOf(currentAssignee) >= 0;
    currentAssignee = '';
    role = 'general';
    if (sessionTimer) window.clearTimeout(sessionTimer);
    if (sessionInterval) window.clearInterval(sessionInterval);
    sessionTimer = null;
    sessionInterval = null;
    sessionDeadline = 0;
    if (unsubscribeFirebase) {
      unsubscribeFirebase();
      unsubscribeFirebase = null;
    }
    state = emptyState();
    queriedNumber = '';
    lastReceivedNumber = '';
    byId('query-number').value = '';
    clear(byId('query-result'));
    byId('assignee').value = '';
    byId('staff-password').value = '';
    byId('staff-password').hidden = true;
    renderAll();
    if (firebaseStore) {
      try {
        await firebaseStore.logout();
        setConnectionStatus('ready', 'Firebase 已連線，請登入職號');
      } catch (error) {
        setConnectionStatus('error', 'Firebase 登出失敗');
        notify(firebaseErrorMessage(error), true);
      }
    }
    if (isAutomatic) notify(wasStaff ? '管理職號登入已滿8小時，已自動登出，請重新登入。' : '閒置超過10分鐘，已自動登出。');
  }

  function resetSessionTimer() {
    if (!currentAssignee) return;
    if (sessionTimer) window.clearTimeout(sessionTimer);
    var isStaff = STAFF_EMPLOYEE_NUMBERS.indexOf(currentAssignee) >= 0;
    // Staff: fixed 8-hour window from login (not extended by activity). Others: 10-minute idle timeout.
    var staffDeadline = isStaff && firebaseStore && firebaseStore.staffDeadline ? firebaseStore.staffDeadline() : 0;
    sessionDeadline = isStaff && staffDeadline ? staffDeadline : Date.now() + SESSION_TIMEOUT_MS;
    function checkExpiry(){var shared=isStaff&&firebaseStore&&firebaseStore.staffDeadline?firebaseStore.staffDeadline():0;if(isStaff&&shared>Date.now()){sessionDeadline=shared;sessionTimer=window.setTimeout(checkExpiry,Math.min(shared-Date.now(),2147483000));return;}logoutAssignee(true);}
    sessionTimer = window.setTimeout(checkExpiry, Math.max(0, sessionDeadline - Date.now()));
    if (!sessionInterval) {
      sessionInterval = window.setInterval(updateSessionCountdown, 1000);
    }
    updateSessionCountdown();
  }

  function startFirebaseSubscription() {
    if (unsubscribeFirebase) unsubscribeFirebase();
    unsubscribeFirebase = firebaseStore.subscribe(function (nextState) {
      state = nextState;
      setConnectionStatus('synced', 'Firebase 已同步');
      renderAll();

    }, function (error) {
      setConnectionStatus('error', '離線／尚未同步');
      notify(firebaseErrorMessage(error), true);
    });
  }

  async function loginAssignee() {
    if (!firebaseStore) throw new Error('Firebase 尚在連線中，請稍後再試。');
    var employeeNumber = normalizeAssignee(byId('assignee').value);
    setConnectionStatus('connecting', 'Firebase 登入中');
    await firebaseStore.login(employeeNumber, byId('staff-password').value);
    byId('staff-password').value = '';
    var requestedStaffAccess = role === 'staff';
    role = STAFF_EMPLOYEE_NUMBERS.indexOf(employeeNumber) >= 0 ? 'staff' : 'general';
    currentAssignee = employeeNumber;
    if (canAccessStaff(role, currentAssignee)) startFirebaseSubscription();
    else {
      state = emptyState();
      setConnectionStatus('ready', '已登入，可查詢公文進度');
    }
    resetSessionTimer();
    var deniedStaffAccess = requestedStaffAccess && !canAccessStaff(role, currentAssignee);
    renderAll();
    notify('職號 ' + currentAssignee + ' 已登入 Firebase 測試資料。');
    if (deniedStaffAccess) notify('此職號沒有事務組權限，已切換為一般人員。', true);
  }

  function showReceivedResult(number) {
    var record = findDocument(number);
    clear(byId('deliver-result'));
    byId('deliver-result').appendChild(recordCard(record));
  }

  async function runRegisterReceived(number) {
    if (!canAccessStaff(role, currentAssignee)) throw new Error('只有事務組管理者可以登記收文。');
    var normalized = normalizeIndexDocumentNumber(number);
    lastReceivedNumber = normalized;
    await firebaseStore.receive(normalized, currentAssignee);
    notify('已登記為已收文。');
  }

  function renderManage() {
    var body = byId('manage-list');
    clear(body);
    if (!canAccessStaff(role, currentAssignee)) return;
    var hasPending = state.documents.some(function (item) {
      return statusModel.normalize(item.status) === STATUS.RECEIVED;
    });
    var records = filterAndSortPendingCases(state.documents, manageSearchQuery);
    if (!records.length) {
      body.appendChild(el('p', 'empty', hasPending && manageSearchQuery.trim() ? '查無符合的文號。' : '目前沒有待處理案件。'));
      return;
    }
    records.forEach(function (record) {
      var row = el('article', 'case-row');
      var info = el('div');
      info.appendChild(el('strong', '', record.documentNumber));
      if (hasConfidentialMarker(state, record.documentNumber, true)) info.appendChild(el('span', 'confidential-label', '密'));
      var badge = el('span', 'badge', statusLabel(record.status));
      badge.dataset.status = statusModel.normalize(record.status);
      info.appendChild(badge);
      info.appendChild(el('small', '', '最後更新：' + record.updatedAt));
      row.appendChild(info);
      var actions = el('div', 'row-actions');
      actions.appendChild(actionButton('歸檔', 'primary', function () {
        runManage(record.documentNumber, 'ARCHIVE');
      }));
      actions.appendChild(actionButton('退文', 'danger', function () {
        selectedRejectId = record.documentNumber;
        byId('reject-doc').textContent = '文號：' + record.documentNumber;
        byId('reject-dialog').showModal();
      }));
      row.appendChild(actions);
      body.appendChild(row);
    });
  }

  function actionButton(text, className, callback) {
    var button = el('button', 'button ' + className, text);
    button.type = 'button';
    button.addEventListener('click', callback);
    return button;
  }

  async function runManage(documentNumber, action) {
    try {
      if (!canAccessStaff(role, currentAssignee)) {
        throw new Error('請先以事務組身分登入。');
      }
      if (action !== 'ARCHIVE') throw new Error('不支援的管理操作。');
      await firebaseStore.archive(documentNumber, currentAssignee);
      notify('歸檔完成。');
    } catch (error) {
      notify(mutationErrorMessage(error), true);
    }
  }

  function renderHistory() {
    var body = byId('history-list');
    clear(body);
    var headers = ['日期時間', '公文文號', '動作', '退文原因', '操作帳號'];
    var table = el('table', 'history-table');
    var head = el('thead');
    var headRow = el('tr');
    headers.forEach(function (header) {
      headRow.appendChild(el('th', '', header));
    });
    head.appendChild(headRow);
    table.appendChild(head);
    var tableBody = el('tbody');
    groupHistoryByDocument(state.history).forEach(function (group) {
      var row = el('tr');
      var values = [
        group.firstAt === group.lastAt ? group.firstAt : group.firstAt + ' → ' + group.lastAt,
        group.documentNumber,
        group.flow.join(' → '),
        group.reasons.length ? group.reasons.join('、') : '—',
        group.actors.join(' → ')
      ];
      values.forEach(function (value, index) {
        var cell = el('td', '', value);
        cell.dataset.label = headers[index];
        if (index === 2) {
          cell.textContent = '';
          cell.appendChild(el('span', 'workflow-flow', value));
          var detailButton = el('button', 'history-detail-toggle', '查看明細');
          detailButton.type = 'button';
          detailButton.setAttribute('aria-expanded', 'false');
          cell.appendChild(detailButton);
        }
        row.appendChild(cell);
      });
      tableBody.appendChild(row);
      var detailRow = el('tr', 'history-detail-row');
      detailRow.hidden = true;
      var detailCell = el('td');
      detailCell.colSpan = headers.length;
      var detailTable = el('table', 'history-detail-table');
      var detailHead = el('thead');
      var detailHeadRow = el('tr');
      headers.forEach(function (header) {
        detailHeadRow.appendChild(el('th', '', header));
      });
      detailHead.appendChild(detailHeadRow);
      detailTable.appendChild(detailHead);
      var detailBody = el('tbody');
      group.events.forEach(function (event) {
        var eventRow = el('tr');
        [
          event.occurredAt || '—',
          event.documentNumber || '—',
          event.action || '—',
          event.reason || '—',
          event.actor || '—'
        ].forEach(function (value, index) {
          var eventCell = el('td', '', value);
          eventCell.dataset.label = headers[index];
          eventRow.appendChild(eventCell);
        });
        detailBody.appendChild(eventRow);
      });
      detailTable.appendChild(detailBody);
      detailCell.appendChild(detailTable);
      detailRow.appendChild(detailCell);
      tableBody.appendChild(detailRow);
      row.querySelector('.history-detail-toggle').addEventListener('click', function (event) {
        detailRow.hidden = !detailRow.hidden;
        event.currentTarget.setAttribute('aria-expanded', String(!detailRow.hidden));
        event.currentTarget.textContent = detailRow.hidden ? '查看明細' : '收合明細';
      });
    });
    table.appendChild(tableBody);
    body.appendChild(table);
  }

  function renderAll() {
    var staffAccess = canAccessStaff(role, currentAssignee);
    byId('role-label').textContent = role === 'staff' ? '事務組測試人員' : '一般測試人員';
    byId('role-toggle').disabled = !canSwitchRole(currentAssignee);
    byId('role-toggle').title = currentAssignee ? '請先登出目前職號' : '';
    var panels = allowedPanels(role, currentAssignee);
    document.querySelectorAll('.tab').forEach(function (tab) {
      var enabled = panels.indexOf(tab.dataset.panel) >= 0;
      tab.disabled = !enabled;
      tab.setAttribute('aria-disabled', String(!enabled));
    });
    byId('tab-manage').hidden = false;
    byId('usage-report-button').hidden = !staffAccess;
    byId('staff-password-change').hidden = !staffAccess;
    byId('confidential-legend').hidden = !staffAccess;
    var activePanel = document.querySelector('.panel.active');
    if (!activePanel || panels.indexOf(activePanel.id.replace('panel-', '')) < 0) activate(panels[0]);
    renderManage();
    renderHistory();
    renderInputMode();
    renderMatrix();
    renderAssigneeSession();
    renderQuery();
    if (lastReceivedNumber && findDocument(lastReceivedNumber)) showReceivedResult(lastReceivedNumber);
  }

  function activate(name) {
    if (allowedPanels(role, currentAssignee).indexOf(name) < 0) return;
    document.querySelectorAll('.tab').forEach(function (tab) {
      tab.classList.toggle('active', tab.dataset.panel === name);
      tab.setAttribute('aria-selected', String(tab.dataset.panel === name));
    });
    document.querySelectorAll('.panel').forEach(function (panel) {
      panel.classList.toggle('active', panel.id === 'panel-' + name);
    });
  }

  document.querySelectorAll('.tab').forEach(function (tab) {
    tab.addEventListener('click', function () { activate(tab.dataset.panel); });
  });

  byId('role-toggle').addEventListener('click', function () {
    if (!canSwitchRole(currentAssignee)) {
      notify('請先登出目前職號，再切換身分。', true);
      return;
    }
    role = role === 'general' ? 'staff' : 'general';
    renderAll();
    notify('已切換為' + byId('role-label').textContent + '。');
  });

  byId('manage-search').addEventListener('input', function () {
    manageSearchQuery = byId('manage-search').value;
    renderManage();
  });

  byId('manual-receive-form').addEventListener('submit', async function (event) {
    event.preventDefault();
    try {
      var number = byId('manual-document-number').value;
      await runRegisterReceived(number);
      byId('manual-document-number').value = '';
    } catch (error) {
      notify(mutationErrorMessage(error), true);
    }
  });

  byId('assignee-login').addEventListener('click', async function () {
    try {
      await loginAssignee();
    } catch (error) {
      notify(error.message, true);
    }
  });
  byId('assignee').addEventListener('keydown', function (event) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    byId('assignee-login').click();
  });
  byId('assignee-logout').addEventListener('click', async function () {
    await logoutAssignee(false);
    notify('已登出。');
  });
  ['click', 'keydown', 'pointerdown', 'touchstart'].forEach(function (eventName) {
    document.addEventListener(eventName, resetSessionTimer, { passive: true });
  });

  byId('input-mode-graphic').addEventListener('click', function () {
    inputMode = 'graphic';
    renderInputMode();
  });
  byId('input-mode-manual').addEventListener('click', function () {
    inputMode = 'manual';
    renderInputMode();
  });
  byId('index-draft').addEventListener('click', function () {
    indexType = 'draft';
    renderMatrix();
  });
  byId('index-receive').addEventListener('click', function () {
    indexType = 'receive';
    renderMatrix();
  });
  byId('index-year').addEventListener('change', renderMatrix);
  byId('index-page').addEventListener('change', renderMatrix);
  byId('index-prev').addEventListener('click', function () {
    byId('index-page').value = clampIndexPage(byId('index-page').value) - 1;
    renderMatrix();
  });
  byId('index-next').addEventListener('click', function () {
    byId('index-page').value = clampIndexPage(byId('index-page').value) + 1;
    renderMatrix();
  });
  byId('document-matrix').addEventListener('click', async function (event) {
    var button = event.target.closest('[data-document-number]');
    if (!button) return;
    try {
      var existing = findDocument(button.dataset.documentNumber);
      if (existing && !shouldReceiveFromMatrix(existing, canAccessStaff(role, currentAssignee))) {
        queriedNumber = existing.documentNumber;
        byId('query-number').value = queriedNumber;
        renderQuery();
        activate('query');
        if (firebaseStore && firebaseStore.recordUsage) void firebaseStore.recordUsage('QUERY', queriedNumber);
      } else {
        await runRegisterReceived(button.dataset.documentNumber);
      }
    } catch (error) {
      notify(mutationErrorMessage(error), true);
    }
  });

  var queriedNumber = '';
  function renderQuery() {
    if (!queriedNumber) return;
    var result = byId('query-result');
    clear(result);
    var record = findDocument(queriedNumber);
    result.appendChild(record ? recordCard(record) : el('p', 'empty', '查無此文號資料。'));
  }
  byId('query-form').addEventListener('submit', async function (event) {
    event.preventDefault();
    try {
      queriedNumber = normalizeIndexDocumentNumber(byId('query-number').value);
      if (canAccessStaff(role, currentAssignee)) {
        renderQuery();
        if (firebaseStore && firebaseStore.recordUsage) void firebaseStore.recordUsage('QUERY', queriedNumber, findDocument(queriedNumber) ? 'success' : 'not_found');
      } else {
        var record = await firebaseStore.queryDocument(queriedNumber);
        state.documents = state.documents.filter(function (item) { return item.documentNumber !== queriedNumber; });
        if (record) state.documents.push(record);
        renderQuery();
      }
    } catch (error) { notify(firebaseErrorMessage(error), true); }
  });

  byId('reason').addEventListener('change', function () {
    var other = byId('other-wrap');
    other.hidden = byId('reason').value !== '其它';
    byId('other').required = !other.hidden;
  });

  byId('reject-form').addEventListener('submit', async function (event) {
    event.preventDefault();
    var form = event.currentTarget;
    try {
      if (!canAccessStaff(role, currentAssignee)) {
        throw new Error('請先以事務組身分登入。');
      }
      var reason = validateRejectionReason(byId('reason').value, byId('other').value);
      await firebaseStore.reject(selectedRejectId, currentAssignee, reason);
      byId('reject-dialog').close();
      form.reset();
      byId('other-wrap').hidden = true;
      renderAll();
      notify('退文完成。');
    } catch (error) {
      notify(mutationErrorMessage(error), true);
    }
  });

  byId('cancel-reject').addEventListener('click', function () { byId('reject-dialog').close(); });

  window.addEventListener('usage-record-status', function(event) {
    var badge = byId('usage-status');
    if (badge) badge.textContent = event.detail === 'synced' ? '使用紀錄已同步' : '使用紀錄尚未同步';
  });
  byId('staff-save-password').addEventListener('click',async function(){try{if(byId('staff-new-password').value!==byId('staff-confirm-password').value)throw Error('兩次輸入的密碼不相同。');await firebaseStore.changePassword(byId('staff-new-password').value);byId('staff-new-password').value='';byId('staff-confirm-password').value='';notify('管理密碼已更新。');}catch(error){notify(error.message,true);}});
  byId('assignee').addEventListener('input', function(){byId('staff-password').hidden = STAFF_EMPLOYEE_NUMBERS.indexOf(byId('assignee').value.trim()) < 0;});
  renderAll();
  async function connectFirebaseStore() {
    firebaseStore = window.firebaseDocumentStore;
    if (!firebaseStore) {
      setConnectionStatus('error', 'Firebase 設定未完成');
      return;
    }
    setConnectionStatus('ready', 'Firebase 已連線，請登入職號');
    try {var session = await firebaseStore.staffSession();if(session){currentAssignee=session.employeeNumber;role='staff';startFirebaseSubscription();resetSessionTimer();renderAll();}}catch(error){notify(error.message,true);}
  }
  window.addEventListener('pageshow',function(event){if(event.persisted)location.reload();});
  window.addEventListener('firebase-store-ready', connectFirebaseStore, { once: true });
  if (window.firebaseDocumentStore) connectFirebaseStore();
  window.setTimeout(function () {
    if (!firebaseStore) setConnectionStatus('error', 'Firebase 設定未完成');
  }, 8000);
  return api;
});
