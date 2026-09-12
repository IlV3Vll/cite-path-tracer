let currentTabId = null;
let currentDoi = null;
let currentBotMessageDiv = null;

const chatContainer = document.getElementById('chat-container');
const promptInput = document.getElementById('prompt-input');
const sendBtn = document.getElementById('send-btn');
const doiDisplay = document.getElementById('doi-display');

// 메시지 UI 렌더링 함수
function appendMessage(sender, text) {
  const msgDiv = document.createElement('div');
  msgDiv.className = `message ${sender === 'user' ? 'msg-user' : 'msg-bot'}`;
  msgDiv.textContent = text;
  chatContainer.appendChild(msgDiv);
  chatContainer.scrollTop = chatContainer.scrollHeight;
}

// panel.js 초기화 부분
chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  if (!tabs || tabs.length === 0) return;
  currentTabId = tabs[0].id.toString();
  const currentUrl = tabs[0].url;
  const currentTitle = tabs[0].title;
  
  chrome.storage.local.get([currentTabId, `history_${currentTabId}`], (result) => {
    // 1. 클라이언트 정규식으로 찾은 DOI가 있는지 확인
    if (result[currentTabId]) {
      currentDoi = result[currentTabId];
      doiDisplay.textContent = currentDoi;
      doiDisplay.style.color = "#0056b3";
      promptInput.disabled = false;
      sendBtn.disabled = false;
    } else {
      // 2. DOI가 없다면 서버에 정밀 분석 요청
      doiDisplay.textContent = "서버에서 논문 정보를 분석 중입니다...";
      doiDisplay.style.color = "#888";
      promptInput.disabled = true;
      sendBtn.disabled = true;
      
      chrome.runtime.sendMessage({
        action: 'ANALYZE_URL',
        tabId: currentTabId,
        url: currentUrl,
        title: currentTitle
      });
    }

  chrome.storage.local.get([`history_${currentTabId}`], (result) => {
      const history = result[`history_${currentTabId}`] || [];
      history.forEach(chat => appendMessage(chat.role, chat.text));
    });
  });
});

// 백그라운드 및 서버에서 전달되는 모든 메시지 통합 수신 리스너
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // tabId 타입 불일치 방지를 위해 문자열로 변환 후 비교
  if (!message.tabId || String(message.tabId) !== String(currentTabId)) return;

  switch (message.action) {
    case 'ANALYZE_RESULT':
      if (message.doi) {
            setDoiFound(message.doi);
          } else {
            doiDisplay.textContent = "논문(DOI)을 식별할 수 없습니다.";
            doiDisplay.style.color = "#dc3545";
            promptInput.disabled = false; // 일반 웹 요약 기능으로 쓸 수 있도록 활성화
            promptInput.placeholder = "일반 웹페이지로 인식되었습니다. 자유롭게 질문하세요.";
          }
      break;

    case 'BOT_REPLY_START':
      // 봇 말풍선 미리 생성
      currentBotMessageDiv = document.createElement('div');
      currentBotMessageDiv.className = 'message msg-bot';
      chatContainer.appendChild(currentBotMessageDiv);
      chatContainer.scrollTop = chatContainer.scrollHeight;
      break;

    case 'BOT_REPLY_CHUNK':
      // 스트리밍 데이터 실시간 이어 붙이기
      if (currentBotMessageDiv) {
        currentBotMessageDiv.textContent += message.chunk;
        chatContainer.scrollTop = chatContainer.scrollHeight;
      }
      break;

    case 'BOT_REPLY_END':
      // 스트리밍 완료 후 컨트롤 활성화
      currentBotMessageDiv = null;
      sendBtn.disabled = false;
      promptInput.disabled = false;
      promptInput.focus();
      break;
      
    case 'BOT_REPLY_ERROR':
      currentBotMessageDiv = null;
      appendMessage('bot', message.text);
      sendBtn.disabled = false;
      promptInput.disabled = false;
      break;
  }
});

// 프롬프트 전송 이벤트
sendBtn.addEventListener('click', () => {
  const text = promptInput.value.trim();
  if (!text || !currentTabId) return;

  // 1. UI에 즉시 유저 메시지 표시
  appendMessage('user', text);
  promptInput.value = '';
  sendBtn.disabled = true;
  promptInput.disabled = true; // 응답 대기 중 중복 입력 방지

  // 2. Background로 메시지 전달
  chrome.runtime.sendMessage({
    action: 'SEND_PROMPT',
    tabId: currentTabId,
    doi: currentDoi,
    prompt: text
  });
});

// 엔터키 전송 지원 (Shift+Enter는 줄바꿈)
promptInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendBtn.click();
  }
});