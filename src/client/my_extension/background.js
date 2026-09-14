const API_BASE_URL = 'https://meyer-converter-admit-meals.trycloudflare.com'; //'http://localhost:8000';

const generalDoiRegex = /10\.\d{4,9}\/[-._;()/:A-Z0-9]+/i;
const pdfNameRegex = /(\d{7}\.\d{7})\.pdf/i;
const arxivRegex = /arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})/i;

const doiCache = new Map();
const processedUrls = new Map();

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
  chrome.sidePanel.setOptions({ enabled: false });
});

chrome.storage.local.get(null, (items) => {
  for (const [key, value] of Object.entries(items)) {
    if (!key.startsWith('history_') && !isNaN(key)) {
      const tabId = parseInt(key, 10);
      doiCache.set(tabId, value);
      
      chrome.sidePanel.setOptions({ tabId: tabId, path: 'panel.html', enabled: true }).catch(() => {});
    }
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab.url) {
    processTabForDoi(tabId, tab.url, tab.title);
  }
});

async function processTabForDoi(tabId, tabUrl, tabTitle) {
  if (!tabUrl || tabUrl.startsWith('chrome://') || tabUrl.startsWith('about:')) return;

  if (processedUrls.get(tabId) === tabUrl) {
    return;
  }
  processedUrls.set(tabId, tabUrl);

  markLoading(tabId);

  const targetString = decodeURIComponent(tabUrl + " " + (tabTitle || ""));
  let extractedDoi = null;

  const generalMatch = targetString.match(generalDoiRegex);
  const arxivMatch = tabUrl.match(arxivRegex);

  if (generalMatch) {
    extractedDoi = generalMatch[0];
  } else if (arxivMatch) {
    extractedDoi = `10.48550/arXiv.${arxivMatch[1]}`;
  } else {
    const pdfMatch = targetString.match(pdfNameRegex);
    if (pdfMatch) extractedDoi = "10.1145/" + pdfMatch[1];
  }

  if (extractedDoi) {
    markDoiFound(tabId, extractedDoi);
    return;
  }
  
  try {
    // 🚀 상단 상수를 사용하여 요청
    const res = await fetch(`${API_BASE_URL}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: tabUrl, title: tabTitle })
    });
    
    if (!res.ok) throw new Error(`Server status: ${res.status}`);

    const data = await res.json();
    if (data.doi) {
      markDoiFound(tabId, data.doi);
    } else {
      markDoiNotFound(tabId);
    }
  } catch (err) {
    if (err.message === "Failed to fetch" || err.message.includes("Server status")) {
      console.log(`[Tab ${tabId}] 서버와 연결할 수 없습니다.`);
      markServerError(tabId);
    } else {
      console.log(`[Tab ${tabId}] DOI 분석 중 오류 발생:`, err.message);
      markDoiNotFound(tabId);
    }
  }
}

// Doi Status Marking Functions
function markDoiFound(tabId, doi) {
  const numericTabId = parseInt(tabId, 10);
  chrome.action.setBadgeText({ text: 'DETECTED', tabId: numericTabId });
  chrome.action.setBadgeBackgroundColor({ color: '#0056b3', tabId: numericTabId });
  
  doiCache.set(numericTabId, doi);
  chrome.storage.local.set({ [numericTabId.toString()]: doi });
  
  chrome.sidePanel.setOptions({ tabId: numericTabId, path: 'panel.html', enabled: true });
}

function markDoiNotFound(tabId) {
  const numericTabId = parseInt(tabId, 10);
  chrome.action.setBadgeText({ text: 'X', tabId: numericTabId });
  chrome.action.setBadgeBackgroundColor({ color: '#dc3545', tabId: numericTabId });
  
  doiCache.delete(numericTabId);
  chrome.storage.local.remove(numericTabId.toString());
  
  chrome.sidePanel.setOptions({ tabId: numericTabId, enabled: false });
}

function markServerError(tabId) {
  const numericTabId = parseInt(tabId, 10);
  chrome.action.setBadgeText({ text: 'ERR', tabId: numericTabId });
  chrome.action.setBadgeBackgroundColor({ color: '#ff9800', tabId: numericTabId });

  doiCache.delete(numericTabId);
  chrome.storage.local.remove(numericTabId.toString());

  chrome.sidePanel.setOptions({ tabId: numericTabId, enabled: false });
}

function markLoading(tabId) {
  const numericTabId = parseInt(tabId, 10);
  chrome.action.setBadgeText({ text: '...', tabId: numericTabId });
  chrome.action.setBadgeBackgroundColor({ color: '#888', tabId: numericTabId });
}

chrome.action.onClicked.addListener(async (tab) => {
  if (doiCache.has(tab.id)) {
    try {
      await chrome.sidePanel.open({ tabId: tab.id, windowId: tab.windowId });
    } catch (err) {
      await chrome.sidePanel.setOptions({ tabId: tab.id, path: 'panel.html', enabled: true });
      await chrome.sidePanel.open({ tabId: tab.id, windowId: tab.windowId });
    }
  } else {
    if (!tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://') || tab.url.startsWith('about:')) return;
    
    chrome.action.getBadgeText({ tabId: tab.id }, (badgeText) => {
      const message = (badgeText === 'ERR') 
        ? '서버가 꺼져 있거나 연결할 수 없습니다.' 
        : '이 페이지에서 논문 DOI나 아카이브 정보를 찾을 수 없습니다.';
        
      chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: showToastAlert,
        args: [message]
      }).catch(err => console.error(err));
    });
  }
});

function showToastAlert(messageText) {
  const existing = document.getElementById('doi-extension-toast');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.id = 'doi-extension-toast';
  toast.textContent = messageText;
  
  Object.assign(toast.style, {
    position: 'fixed', bottom: '30px', right: '30px', backgroundColor: '#333', color: '#fff',
    padding: '12px 24px', borderRadius: '8px', boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
    zIndex: '2147483647', fontFamily: 'sans-serif', fontSize: '14px', opacity: '0', transition: 'opacity 0.3s ease-in-out'
  });

  document.body.appendChild(toast);
  requestAnimationFrame(() => toast.style.opacity = '1');
  setTimeout(() => { toast.style.opacity = '0'; setTimeout(() => toast.remove(), 300); }, 3000);
}

async function saveChatHistory(tabId, role, text) {
  const historyKey = `history_${tabId}`;
  const result = await chrome.storage.local.get([historyKey]);
  const history = result[historyKey] || [];
  history.push({ role, text });
  await chrome.storage.local.set({ [historyKey]: history });
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'SEND_PROMPT') {
    saveChatHistory(request.tabId, 'user', request.prompt).then(() => {
        chrome.tabs.get(parseInt(request.tabId), (tab) => {
          simulateServerRequest(request.tabId, request.doi, request.prompt, tab ? tab.url : null, tab ? tab.title : null);
        });
    });
  }
});

async function simulateServerRequest(tabId, doi, prompt, url, title) {
  try {
    // 🚀 상단 상수를 사용하여 요청
    const response = await fetch(`${API_BASE_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tabId, doi, prompt, url, title })
    });

    if (!response.ok) throw new Error(`Server Error: ${response.status}`);

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    
    let fullReply = "";
    let buffer = "";

    chrome.runtime.sendMessage({ action: 'BOT_REPLY_START', tabId: tabId }).catch(() => {});

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop(); 

      for (const line of lines) {
        if (line.startsWith('data: ')) {
          const jsonStr = line.slice(6).trim();
          if (!jsonStr) continue;

          try {
            const data = JSON.parse(jsonStr);
            
            if (data.graph_data) {
                chrome.runtime.sendMessage({
                    action: 'RENDER_GRAPH',
                    tabId: tabId,
                    payload: data.graph_data
                }).catch(() => {});
                await saveChatHistory(tabId, 'graph', JSON.stringify(data.graph_data));
            }

            if (data.chunk) {
              fullReply += data.chunk;
              chrome.runtime.sendMessage({
                action: 'BOT_REPLY_CHUNK',
                tabId: tabId,
                chunk: data.chunk
              }).catch(() => {});
            }
            
            if (data.done) {
              await saveChatHistory(tabId, 'bot', fullReply);
              chrome.runtime.sendMessage({ action: 'BOT_REPLY_END', tabId: tabId }).catch(() => {});
            }
          } catch (e) {
            console.error("JSON 파싱 에러 발생:", e);
            console.error("문제가 된 데이터 문자열:", jsonStr);
          }
        }
      }
    }
  } catch (error) {
    console.error("서버 통신 실패:", error);
    const errorMsg = "서버와 통신하는 중 문제가 발생했습니다.";
    await saveChatHistory(tabId, 'bot', errorMsg);
    chrome.runtime.sendMessage({ action: 'BOT_REPLY_ERROR', tabId: tabId, text: errorMsg }).catch(() => {});
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  doiCache.delete(tabId);
  processedUrls.delete(tabId);
  const cacheKey = tabId.toString();
  const historyKey = `history_${tabId}`;
  chrome.storage.local.remove([cacheKey, historyKey]);
});