let currentTabId = null;
let currentDoi = null;
let currentBotMessageDiv = null;
let currentBotGraphContainer = null; 
let currentBotTextContainer = null; 
let currentBotRawText = "";
let currentLoadingDiv = null;

const chatContainer = document.getElementById('chat-container');
const promptInput = document.getElementById('prompt-input');
const sendBtn = document.getElementById('send-btn');
const doiDisplay = document.getElementById('doi-display');

function appendMessage(sender, text) {
  const msgDiv = document.createElement('div');
  msgDiv.className = `message ${sender === 'user' ? 'msg-user' : 'msg-bot'}`;

  if (sender === 'bot') {
    msgDiv.innerHTML = `<div class="bot-text-container">${marked.parse(text)}</div>`;
  } else {
    msgDiv.textContent = text;
  }

  chatContainer.appendChild(msgDiv);
  scrollToBottom();
  return msgDiv;
}

function scrollToBottom() {
  chatContainer.scrollTop = chatContainer.scrollHeight;
}


chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message.tabId || String(message.tabId) !== String(currentTabId)) return;

  switch (message.action) {
    case 'RENDER_GRAPH':
      const target = currentBotGraphContainer ? currentBotGraphContainer : chatContainer;
      renderGraphUI(message.payload, target);
      break;

    case 'BOT_REPLY_START':
      removeLoadingIndicator();

      currentBotMessageDiv = document.createElement('div');
      currentBotMessageDiv.className = 'message msg-bot';

      currentBotGraphContainer = document.createElement('div');
      currentBotGraphContainer.className = 'bot-graph-container';

      currentBotTextContainer = document.createElement('div');
      currentBotTextContainer.className = 'bot-text-container';

      currentBotMessageDiv.appendChild(currentBotGraphContainer);
      currentBotMessageDiv.appendChild(currentBotTextContainer);

      chatContainer.appendChild(currentBotMessageDiv);
      currentBotRawText = "";
      scrollToBottom();
      break;

    case 'BOT_REPLY_CHUNK':
      if (currentBotTextContainer) {
        currentBotRawText += message.chunk;
        currentBotTextContainer.innerHTML = marked.parse(currentBotRawText);
        scrollToBottom();
      }
      break;

    case 'BOT_REPLY_END':
      currentBotMessageDiv = null;
      currentBotGraphContainer = null;
      currentBotTextContainer = null;
      currentBotRawText = "";
      sendBtn.disabled = false;
      promptInput.disabled = false;
      promptInput.focus();
      scrollToBottom();
      break;

    case 'BOT_REPLY_ERROR':
      removeLoadingIndicator();
      currentBotMessageDiv = null;
      currentBotGraphContainer = null;
      currentBotTextContainer = null;
      appendMessage('bot', message.text);
      sendBtn.disabled = false;
      promptInput.disabled = false;
      break;
  }
});

// show loading indicator
function showLoadingIndicator() {
  if (currentLoadingDiv) return;
  currentLoadingDiv = document.createElement('div');
  currentLoadingDiv.className = 'message msg-bot loading-indicator';
  currentLoadingDiv.innerHTML = `
    <div class="bot-text-container">
      <span class="dot"></span>
      <span class="dot"></span>
      <span class="dot"></span>
    </div>
  `;
  chatContainer.appendChild(currentLoadingDiv);
  scrollToBottom();
}

// remove loading indicator
function removeLoadingIndicator() {
  if (currentLoadingDiv) {
    currentLoadingDiv.remove();
    currentLoadingDiv = null;
  }
}

// send message to server
sendBtn.addEventListener('click', () => {
  const text = promptInput.value.trim();
  if (!text || !currentTabId) return;

  appendMessage('user', text);
  promptInput.value = '';
  sendBtn.disabled = true;
  promptInput.disabled = true;

  showLoadingIndicator();

  chrome.runtime.sendMessage({
    action: 'SEND_PROMPT',
    tabId: currentTabId,
    doi: currentDoi,
    prompt: text
  });
});

promptInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendBtn.click();
  }
});

// background
function setDoiFound(doi) {
  currentDoi = doi;
  doiDisplay.textContent = doi;
  doiDisplay.style.color = "#0056b3";
  promptInput.disabled = false;
  promptInput.placeholder = "이 논문에 대해 질문해보세요...";
  sendBtn.disabled = false;
}

chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  if (!tabs || tabs.length === 0) return;
  currentTabId = tabs[0].id.toString();
  const historyKey = `history_${currentTabId}`;

  chrome.storage.local.get([currentTabId, historyKey], (result) => {
    if (result[currentTabId]) {
      setDoiFound(result[currentTabId]);
    } else {
      doiDisplay.textContent = "오류: 이 페이지에서 DOI를 찾을 수 없습니다.";
      doiDisplay.style.color = "#dc3545";
      promptInput.disabled = true;
      sendBtn.disabled = true;
    }

    const history = result[historyKey] || [];
    let lastBotBubble = null;

    history.forEach(chat => {
      if (chat.role === 'graph') {
        try {
          lastBotBubble = document.createElement('div');
          lastBotBubble.className = 'message msg-bot';

          const graphContainer = document.createElement('div');
          graphContainer.className = 'bot-graph-container';
          lastBotBubble.appendChild(graphContainer);

          renderGraphUI(JSON.parse(chat.text), graphContainer);
          chatContainer.appendChild(lastBotBubble);
        } catch (e) {}
      } else if (chat.role === 'bot') {
        if (lastBotBubble) {
          const textContainer = document.createElement('div');
          textContainer.className = 'bot-text-container';
          textContainer.innerHTML = marked.parse(chat.text);
          lastBotBubble.appendChild(textContainer);
          lastBotBubble = null;
        } else {
          appendMessage(chat.role, chat.text);
        }
      } else {
        appendMessage(chat.role, chat.text);
        lastBotBubble = null;
      }
    });
    scrollToBottom();
  });
});

// path graph building
function buildGraphFromPaths(paths) {
  const nodeMap = new Map();
  const edges = [];

  paths.forEach(pathObj => {
    const nodes = pathObj.path_nodes;
    const pathType = pathObj.path_type;

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (!nodeMap.has(n.id)) {
        nodeMap.set(n.id, n);
      }

      if (i > 0) {
        edges.push({
          source: nodes[i - 1].id,
          target: n.id,
          relation: n.relation,
          type: pathType
        });
      }
    }
  });

  return { nodes: Array.from(nodeMap.values()), edges };
}

function layoutGraph(nodes, edges, width, height) {
  const positions = new Map();

  nodes.forEach(n => {
    const rnd = mulberry32(hashSeed(n.id));
    positions.set(n.id, {
      x: width / 2 + (rnd() - 0.5) * width * 0.4,
      y: height / 2 + (rnd() - 0.5) * height * 0.4
    });
  });

  const REPULSION = 3500;
  const SPRING_LEN = 120;
  const SPRING_K = 0.02;
  const CENTER_K = 0.01;
  const ITERATIONS = nodes.length > 1 ? 200 : 0;
  const PAD = 50;

  for (let iter = 0; iter < ITERATIONS; iter++) {
    const forces = new Map();
    nodes.forEach(n => forces.set(n.id, { x: 0, y: 0 }));

    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = positions.get(nodes[i].id);
        const b = positions.get(nodes[j].id);
        let dx = a.x - b.x, dy = a.y - b.y;
        let dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
        const force = REPULSION / (dist * dist);
        const fx = (dx / dist) * force, fy = (dy / dist) * force;
        forces.get(nodes[i].id).x += fx; forces.get(nodes[i].id).y += fy;
        forces.get(nodes[j].id).x -= fx; forces.get(nodes[j].id).y -= fy;
      }
    }

    edges.forEach(e => {
      const a = positions.get(e.source), b = positions.get(e.target);
      if (!a || !b) return;
      let dx = b.x - a.x, dy = b.y - a.y;
      let dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const force = SPRING_K * (dist - SPRING_LEN);
      const fx = (dx / dist) * force, fy = (dy / dist) * force;
      forces.get(e.source).x += fx; forces.get(e.source).y += fy;
      forces.get(e.target).x -= fx; forces.get(e.target).y -= fy;
    });

    nodes.forEach(n => {
      const pos = positions.get(n.id);
      const f = forces.get(n.id);
      f.x += (width / 2 - pos.x) * CENTER_K;
      f.y += (height / 2 - pos.y) * CENTER_K;
      pos.x = Math.min(width - PAD, Math.max(PAD, pos.x + f.x));
      pos.y = Math.min(height - PAD, Math.max(PAD, pos.y + f.y));
    });
  }

  return positions;
}

/* graph UI rendering */
function renderGraphUI(paths, targetContainer = chatContainer) {
  console.log("[그래프 렌더링 시작] paths 데이터:", paths);
  
  const { nodes, edges } = buildGraphFromPaths(paths);
  console.log("[추출된 노드/엣지]:", nodes, edges);
  
  if (nodes.length === 0) {
    console.warn("그릴 노드가 없어서 렌더링을 취소합니다.");
    return;
  }

  const W = 700, H = 420; // 🚀 그래프 기본 크기 확장
  const positions = layoutGraph(nodes, edges, W, H);

  const wrapper = document.createElement('div');
  wrapper.className = 'graph-research-ui';

  const header = document.createElement('div');
  header.style.display = 'flex';
  header.style.justifyContent = 'space-between';
  header.style.alignItems = 'center';
  header.innerHTML = `
    <span style="font-size:12px; color:#64748b; font-weight:600;">🔍 지식 그래프 탐색 결과</span>
    <span style="font-size:10px; color:#94a3b8;">마우스 휠: 확대/축소 | 드래그: 이동</span>
  `;
  wrapper.appendChild(header);

  const box = document.createElement('div');
  box.className = 'graph-box';

  let svgHTML = `<svg class="graph-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">`;
  
  // 줌/패닝을 위한 내부 그룹(g) 적용
  svgHTML += `<g id="graph-zoom-group">`;

  edges.forEach(e => {
    const a = positions.get(e.source), b = positions.get(e.target);
    if (!a || !b) return;
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    
    let typeClass = '';
    if (e.type === 'citation') typeClass = 'edge-citation';
    else if (e.type === 'similarity') typeClass = 'edge-similarity';

    svgHTML += `
      <g class="edge ${typeClass}" data-source="${cssEscape(e.source)}" data-target="${cssEscape(e.target)}">
        <line class="edge-line" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"></line>
        <text class="edge-rel-label" x="${mx}" y="${my}" text-anchor="middle">${e.relation}</text>
      </g>`;
  });

  nodes.forEach(n => {
    const p = positions.get(n.id);
    const icon = n.role === 'home' ? '🏠' : (n.role === 'target' ? '🎯' : '📄');
    svgHTML += `
      <g class="graph-node role-${n.role}" data-id="${cssEscape(n.id)}" transform="translate(${p.x},${p.y})">
        <circle class="node-circle" r="11"></circle>
        <text class="node-icon" text-anchor="middle" dy="4">${icon}</text>
      </g>`;
  });

  svgHTML += `</g></svg>`;
  box.innerHTML = svgHTML;

  const tooltip = document.createElement('div');
  tooltip.className = 'graph-tooltip';
  box.appendChild(tooltip);

  wrapper.appendChild(box);
  targetContainer.appendChild(wrapper);
  scrollToBottom();

  const svgEl = box.querySelector('.graph-svg');
  const zoomGroup = box.querySelector('#graph-zoom-group');
  let scale = 1;
  let panX = 0, panY = 0;
  let isDragging = false;
  let startX = 0, startY = 0;

  svgEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    const zoomFactor = 1.1;
    if (e.deltaY < 0) {
      scale = Math.min(scale * zoomFactor, 3.5);
    } else {
      scale = Math.max(scale / zoomFactor, 0.5);
    }
    zoomGroup.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
  });

  svgEl.addEventListener('mousedown', (e) => {
    isDragging = true;
    startX = e.clientX - panX;
    startY = e.clientY - panY;
    svgEl.style.cursor = 'grabbing';
  });

  window.addEventListener('mousemove', (e) => {
    if (!isDragging) return;
    panX = e.clientX - startX;
    panY = e.clientY - startY;
    zoomGroup.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
  });

  window.addEventListener('mouseup', () => {
    isDragging = false;
    svgEl.style.cursor = 'default';
  });

  // node hover & click events
  const nodeEls = box.querySelectorAll('.graph-node');
  const edgeEls = box.querySelectorAll('.edge');

  nodeEls.forEach(nodeEl => {
    const id = nodeEl.getAttribute('data-id');
    const nodeData = nodes.find(n => n.id === id);
    const icon = nodeEl.querySelector('.node-icon').textContent;

    nodeEl.addEventListener('mouseenter', () => {
      nodeEl.classList.add('active');
      edgeEls.forEach(edgeEl => {
        const isConnected = edgeEl.getAttribute('data-source') === id || edgeEl.getAttribute('data-target') === id;
        edgeEl.classList.add(isConnected ? 'active' : 'dimmed');
      });
      nodeEls.forEach(other => { if (other !== nodeEl) other.classList.add('dimmed'); });

      tooltip.innerHTML = `<strong>${icon} 논문 정보</strong><br>${nodeData.title}<br><span style="font-size:10px; color:#888;">(클릭하여 제목 복사)</span>`;
      const boxRect = box.getBoundingClientRect();
      const circRect = nodeEl.querySelector('.node-circle').getBoundingClientRect();
      tooltip.style.left = `${circRect.left - boxRect.left + circRect.width / 2}px`;
      tooltip.style.top = `${circRect.top - boxRect.top}px`;
      tooltip.style.opacity = '1';
    });

    nodeEl.addEventListener('mouseleave', () => {
      nodeEl.classList.remove('active');
      edgeEls.forEach(edgeEl => edgeEl.classList.remove('active', 'dimmed'));
      nodeEls.forEach(other => other.classList.remove('dimmed'));
      tooltip.style.opacity = '0';
    });

    nodeEl.addEventListener('click', async () => {
      if (!nodeData.title) return;
      try {
        await navigator.clipboard.writeText(nodeData.title);
        tooltip.innerHTML = `<span style="color: #10b981; font-weight: bold;">✅ 제목이 복사되었습니다!</span><br>${nodeData.title}`;
        setTimeout(() => {
          if (nodeEl.classList.contains('active')) {
            tooltip.innerHTML = `<strong>${icon} 논문 정보</strong><br>${nodeData.title}<br><span style="font-size:10px; color:#888;">(클릭하여 제목 복사)</span>`;
          }
        }, 1500);
      } catch (err) {
        console.error('클립보드 복사 실패:', err);
      }
    });
  });
}

/* graph utils */
function cssEscape(str) {
  return String(str).replace(/["\\]/g, '\\$&');
}

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function buildGraphFromPaths(paths) {
  const nodeMap = new Map();
  const edges = [];

  paths.forEach(pathObj => {
    const nodes = pathObj.path_nodes;
    const pathType = pathObj.path_type || 'similarity'; // 👈 서버에서 온 타입 받기 (기본값 similarity)

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (!nodeMap.has(n.id)) {
        nodeMap.set(n.id, n);
      }
      // 두 번째 노드부터는 앞 노드와의 연결선(Edge) 생성
      if (i > 0) {
        edges.push({
          source: nodes[i - 1].id,
          target: n.id,
          relation: n.relation,
          type: pathType // 👈 생성된 엣지에 타입(citation/similarity) 저장
        });
      }
    }
  });

  return { nodes: Array.from(nodeMap.values()), edges };
}
function mulberry32(seed) {
  let s = seed;
  return function () {
    s |= 0; s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}