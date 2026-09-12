const generalDoiRegex = /10\.\d{4,9}\/[-._;()/:A-Z0-9]+/i;
const pdfNameRegex = /(\d{7}\.\d{7})\.pdf/i;

// 1. 익스텐션 설치 시 기본 사이드 패널 동작 설정
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  chrome.sidePanel.setOptions({ path: 'panel.html', enabled: true });
});

// 앱 실행 시 사이드 패널 동작 보장
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

// 2. 개별 탭의 DOI 탐색 및 패널/배지 상태 갱신 함수
function processTabForDoi(tabId, tabUrl, tabTitle) {
  // 크롬 시스템 페이지 및 빈 URL 예외 처리
  if (!tabUrl || tabUrl.startsWith('chrome://')) return;

  let extractedDoi = null;
  const targetString = decodeURIComponent(tabUrl + " " + (tabTitle || ""));

  // DOI 정규식 매칭
  const generalMatch = targetString.match(generalDoiRegex);
  if (generalMatch) {
    extractedDoi = generalMatch[0];
  } else {
    const pdfMatch = targetString.match(pdfNameRegex);
    if (pdfMatch) {
      extractedDoi = "10.1145/" + pdfMatch[1];
    }
  }

  if (extractedDoi) {
    // --- DOI 감지됨 ---
    chrome.action.setBadgeText({ text: 'DOI', tabId: tabId });
    chrome.action.setBadgeBackgroundColor({ color: '#0056b3', tabId: tabId });

    // 해당 탭 전용 사이드 패널 활성화
    chrome.sidePanel.setOptions({
      tabId: tabId,
      path: 'panel.html',
      enabled: true
    });

    // DOI 캐싱
    chrome.storage.local.set({ [tabId.toString()]: extractedDoi });
  } else {
    // --- DOI 없음 ---
    chrome.action.setBadgeText({ text: '', tabId: tabId });

    // 해당 탭 사이드 패널 비활성화
    chrome.sidePanel.setOptions({
      tabId: tabId,
      enabled: false
    });

    // 캐시 제거
    chrome.storage.local.remove(tabId.toString());
  }
}

// 3. 탭 URL/상태 갱신 감지
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab.url) {
    processTabForDoi(tabId, tab.url, tab.title);
  }
});

// 4. 탭 종료 시 캐시 및 대화 기록 삭제
chrome.tabs.onRemoved.addListener((tabId) => {
  const cacheKey = tabId.toString();
  const historyKey = `history_${tabId}`;
  chrome.storage.local.remove([cacheKey, historyKey], () => {
    console.log(`[Tab ${cacheKey}] 탭 종료로 인한 캐시 및 대화 기록 삭제 완료`);
  });
});

// 대화 내역 저장 유틸리티 함수
async function saveChatHistory(tabId, role, text) {
  const historyKey = `history_${tabId}`;
  const result = await chrome.storage.local.get([historyKey]);
  const history = result[historyKey] || [];
  history.push({ role, text });
  await chrome.storage.local.set({ [historyKey]: history });
}

// 5. 통합 메시지 리스너 (ANALYZE_URL 및 SEND_PROMPT 처리)
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  
  // [A] 서버에 정밀 분석 요청 (DOI 추출)
  if (request.action === 'ANALYZE_URL') {
    fetch('http://localhost:8000/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: request.url, title: request.title })
    })
    .then(res => res.json())
    .then(data => {
      chrome.runtime.sendMessage({
        action: 'ANALYZE_RESULT',
        tabId: request.tabId,
        doi: data.doi // 찾았으면 DOI 문자열, 못찾았으면 null
      }).catch(() => {});
    })
    .catch(err => {
      console.error("URL 분석 통신 실패:", err);
      chrome.runtime.sendMessage({
        action: 'ANALYZE_RESULT',
        tabId: request.tabId,
        doi: null
      }).catch(() => {});
    });
  }

  // [B] 사용자 질문 전송 및 LLM 스트리밍 응답
  if (request.action === 'SEND_PROMPT') {
    chrome.tabs.get(parseInt(request.tabId), (tab) => {
      if (chrome.runtime.lastError) {
        console.error("Tab get error:", chrome.runtime.lastError);
        simulateServerRequest(request.tabId, request.doi, request.prompt, null, null);
        return;
      }
      if (tab) {
        simulateServerRequest(request.tabId, request.doi, request.prompt, tab.url, tab.title);
      }
    });
  }
});

// 6. 서버 스트리밍 요청 처리 함수 (SSE 연동)
async function simulateServerRequest(tabId, doi, prompt, url, title) {
  try {
    const response = await fetch('http://localhost:8000/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tabId, doi, prompt, url, title }) 
    });

    if (!response.ok) {
      throw new Error(`Server Error: ${response.status}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let fullReply = ""; 

    chrome.runtime.sendMessage({ action: 'BOT_REPLY_START', tabId: tabId }).catch(() => {});

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const chunkString = decoder.decode(value, { stream: true });
      const lines = chunkString.split('\n');
      
      for (const line of lines) {
        if (line.startsWith('data: ')) {
          const jsonStr = line.slice(6).trim();
          if (!jsonStr) continue;
          
          try {
            const data = JSON.parse(jsonStr);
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
            console.error("JSON 파싱 에러:", e, "데이터:", jsonStr);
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