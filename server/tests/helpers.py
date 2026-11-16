import json
import threading
import time
import urllib.error
import urllib.request
from contextlib import contextmanager

import uvicorn


@contextmanager
def live_server(app):
    """실제 uvicorn을 임의 포트로 띄운다(httpx 같은 테스트 전용 의존성을 쓰지 않기 위해)."""
    config = uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.time() + 10
    while not server.started:
        if time.time() > deadline:
            raise RuntimeError("서버가 시작되지 않았다")
        time.sleep(0.02)
    port = server.servers[0].sockets[0].getsockname()[1]
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.should_exit = True
        thread.join(timeout=10)


def request(base, path, body=None, token=None, headers=None, method="POST"):
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(base + path, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status, dict(resp.headers), resp.read().decode("utf-8")
    except urllib.error.HTTPError as err:
        return err.code, dict(err.headers), err.read().decode("utf-8")


def parse_sse(raw):
    events = []
    for block in raw.split("\n\n"):
        block = block.strip()
        if block.startswith("data:"):
            events.append(json.loads(block[5:].strip()))
    return events


def sample_body(conversation_id="conv-00000001", question="이 논문은 왜 [3]을 인용했나요?"):
    return {
        "conversationId": conversation_id,
        "question": question,
        "evidence": [
            {
                "evidenceId": "T1E1",
                "paperId": "1706.03762",
                "chunkId": "S2_p3",
                "sectionHeading": "Model Architecture",
                "text": "SECRET-CHUNK-TEXT: the encoder follows prior work [3] closely.",
                "referenceIds": ["bib.bib3"],
            },
            {
                "evidenceId": "T1E2",
                "paperId": "1706.03762",
                "chunkId": "S1_p1",
                "sectionHeading": "Introduction",
                "text": "Recurrent models have been the standard.",
                "referenceIds": [],
            },
        ],
        "references": [
            {
                "paperId": "1706.03762",
                "refKey": "bib.bib3",
                "label": "[3]",
                "title": "SECRET-REF-TITLE",
                "authors": ["A. Author", "B. Writer"],
                "year": "2016",
            }
        ],
    }
