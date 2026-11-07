"""
DuckDB(인용)와 Kùzu(유사도)를 결합한 하이브리드 경로 탐색.

기존 구현의 5가지 하드코딩된 교차 검사(1-hop, 2-hop 조합)를
'이웃 확장 + 양방향 BFS'로 일반화한 버전입니다.
max_depth를 늘려도 케이스 분기가 늘어나지 않습니다.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Iterable, Mapping

logger = logging.getLogger(__name__)

SOURCE = "SOURCE"
CITES = "CITES"          # a -> b : a가 b를 인용
CITED_BY = "CITED_BY"    # a <- b : a가 b에게 인용됨
SIMILAR_TO = "SIMILAR_TO"

_INVERSE = {CITES: CITED_BY, CITED_BY: CITES, SIMILAR_TO: SIMILAR_TO}
_CITATION_RELATIONS = frozenset({CITES, CITED_BY})

_BASE_COST = {CITES: 1.0, CITED_BY: 1.0, SIMILAR_TO: 1.25}


@dataclass(frozen=True, slots=True)
class _Edge:
    neighbor: str
    relation: str
    cost: float


@dataclass(slots=True)
class _Node:
    """BFS 방문 기록: 부모 노드, 부모로부터 들어온 간선, 누적 비용, 홉 수."""
    parent: str | None
    relation: str
    cost: float
    depth: int


class HybridPathMixin:
    """
    다음 속성을 가진 클래스에 믹스인합니다.
      - self._con        : DuckDB connection (papers 테이블: id, "references")
      - self._kuzu_conn  : Kùzu connection  (Paper 노드, SIMILAR_TO 간선)
    """

    REFERENCE_LIMIT = 300        # 노드 1개당 가져올 참고문헌 수
    SIMILAR_LIMIT = 100          # 노드 1개당 가져올 유사 논문 수
    FRONTIER_LIMIT = 500         # 프론티어 상한
    ENABLE_INCOMING_CITATIONS = False  # 역인용(CITED_BY) 탐색 여부

    _kuzu_similarity_score_column: str | None = "score"

    # =====================================================================
    # Public API
    # =====================================================================
    def find_path(
        self,
        source_id: str,
        target_id: str,
        max_depth: int = 3,
    ) -> dict | None:
        """
        source_id 에서 target_id 까지의 최단 하이브리드 경로를 찾습니다.

        인용 간선(CITES / CITED_BY)과 유사도 간선(SIMILAR_TO)을 하나의
        무방향 그래프로 보고 양방향 BFS를 수행합니다. 홉 수가 같은 경로가
        여러 개면 (누적 비용, 노드 id) 순으로 결정론적으로 하나를 고릅니다.

        Args:
            source_id: 출발 논문 id
            target_id: 도착 논문 id
            max_depth: 허용할 최대 홉 수(간선 개수). 1 이상.

        Returns:
            {"type": "citation" | "similarity" | "hybrid",
             "depth": int,
             "path": [{"id": ..., "relation": ...}, ...]}
            경로가 없으면 None.
            path[0]의 relation은 항상 SOURCE이며, path[i]의 relation은
            path[i-1] -> path[i] 로 이동할 때 사용한 간선 종류입니다.
        """
        if not source_id or not target_id:
            return None

        if source_id == target_id:
            return {
                "type": "citation",
                "depth": 0,
                "path": [{"id": source_id, "relation": SOURCE}],
            }

        if max_depth < 1:
            return None

        forward: dict[str, _Node] = {source_id: _Node(None, SOURCE, 0.0, 0)}
        backward: dict[str, _Node] = {target_id: _Node(None, SOURCE, 0.0, 0)}
        f_frontier: set[str] = {source_id}
        b_frontier: set[str] = {target_id}
        f_depth = b_depth = 0

        while f_depth + b_depth < max_depth and (f_frontier or b_frontier):
            expand_forward = bool(f_frontier) and (
                not b_frontier or len(f_frontier) <= len(b_frontier)
            )

            if expand_forward:
                f_frontier = self._advance(f_frontier, forward, invert=False)
                f_depth += 1
                meet = f_frontier & backward.keys()
            else:
                b_frontier = self._advance(b_frontier, backward, invert=True)
                b_depth += 1
                meet = b_frontier & forward.keys()

            if meet:
                best = min(
                    meet,
                    key=lambda n: (forward[n].cost + backward[n].cost, n),
                )
                return self._build_result(best, forward, backward)

        return None

    # =====================================================================
    # BFS 내부
    # =====================================================================
    def _advance(
        self,
        frontier: set[str],
        visited: dict[str, _Node],
        *,
        invert: bool,
    ) -> set[str]:
        """프론티어를 한 레벨 확장하고 새로 방문한 노드 집합을 반환합니다."""
        if not frontier:
            return set()

        neighbors = self._expand(frontier)
        next_frontier: set[str] = set()

        for node in sorted(frontier):  # 결정론적 순서
            base = visited[node]
            for edge in neighbors.get(node, ()):
                if edge.neighbor in visited:
                    continue
                relation = _INVERSE[edge.relation] if invert else edge.relation
                visited[edge.neighbor] = _Node(
                    parent=node,
                    relation=relation,
                    cost=base.cost + edge.cost,
                    depth=base.depth + 1,
                )
                next_frontier.add(edge.neighbor)

        if len(next_frontier) > self.FRONTIER_LIMIT:
            logger.debug(
                "frontier %d개 -> %d개로 절단", len(next_frontier), self.FRONTIER_LIMIT
            )
            keep = set(sorted(next_frontier, key=lambda n: (visited[n].cost, n))
                       [: self.FRONTIER_LIMIT])
            for dropped in next_frontier - keep:
                visited.pop(dropped, None)
            next_frontier = keep

        return next_frontier

    def _build_result(
        self,
        meet: str,
        forward: Mapping[str, _Node],
        backward: Mapping[str, _Node],
    ) -> dict:
        """만난 지점을 기준으로 양쪽 체인을 이어 붙입니다."""
        # source -> meet
        head: list[dict] = []
        cursor: str | None = meet
        while cursor is not None:
            node = forward[cursor]
            head.append({"id": cursor, "relation": node.relation})
            cursor = node.parent
        head.reverse()

        tail: list[dict] = []
        cursor = backward[meet].parent
        prev = meet
        while cursor is not None:
            tail.append({"id": cursor, "relation": backward[prev].relation})
            prev = cursor
            cursor = backward[cursor].parent

        path = head + tail
        relations = {step["relation"] for step in path[1:]}

        if relations <= _CITATION_RELATIONS:
            path_type = "citation"
        elif relations <= {SIMILAR_TO}:
            path_type = "similarity"
        else:
            path_type = "hybrid"

        return {"type": path_type, "depth": len(path) - 1, "path": path}

    # =====================================================================
    # 이웃 확장 (배치 조회)
    # =====================================================================
    def _expand(self, ids: set[str]) -> dict[str, list[_Edge]]:
        """프론티어 전체의 이웃을 한 번에 조회합니다."""
        out: dict[str, list[_Edge]] = {node: [] for node in ids}

        for node, refs in self._fetch_references(ids).items():
            out[node].extend(
                _Edge(ref, CITES, _BASE_COST[CITES]) for ref in refs
            )

        if self.ENABLE_INCOMING_CITATIONS:
            for node, citers in self._fetch_cited_by(ids).items():
                out[node].extend(
                    _Edge(c, CITED_BY, _BASE_COST[CITED_BY]) for c in citers
                )

        for node, sims in self._fetch_similars(ids).items():
            out[node].extend(
                _Edge(sid, SIMILAR_TO, _BASE_COST[SIMILAR_TO] - 0.25 * score)
                for sid, score in sims
            )

        return out

    def _fetch_references(self, ids: Iterable[str]) -> dict[str, list[str]]:
        """papers."references" 를 한 번의 쿼리로 가져옵니다 (정방향 인용)."""
        id_list = sorted(ids)
        if not id_list:
            return {}

        placeholders = ", ".join(["?"] * len(id_list))
        query = f'SELECT id, "references" FROM papers WHERE id IN ({placeholders})'
        try:
            rows = self._con.execute(query, id_list).fetchall()
        except Exception:
            logger.exception("참고문헌 조회 실패 (%d개 노드)", len(id_list))
            return {}

        result: dict[str, list[str]] = {}
        for paper_id, refs in rows:
            trimmed = [r for r in (refs or []) if r][: self.REFERENCE_LIMIT]
            if len(refs or []) > self.REFERENCE_LIMIT:
                logger.debug("%s 의 참고문헌이 %d개에서 절단됨",
                             paper_id, len(refs))
            result[paper_id] = trimmed
        return result

    def _fetch_cited_by(self, ids: Iterable[str]) -> dict[str, list[str]]:
        """
        역방향 인용. papers 전체를 UNNEST 하므로 references 에 대한
        인덱스나 별도의 citations 역테이블이 없으면 비쌉니다.
        느리다면 ENABLE_INCOMING_CITATIONS = False 로 끄세요.
        """
        id_list = sorted(ids)
        if not id_list:
            return {}

        placeholders = ", ".join(["?"] * len(id_list))
        query = f"""
            SELECT u.ref AS cited, p.id AS citing
            FROM papers AS p, UNNEST(p."references") AS u(ref)
            WHERE u.ref IN ({placeholders})
            LIMIT {self.REFERENCE_LIMIT * len(id_list)}
        """
        try:
            rows = self._con.execute(query, id_list).fetchall()
        except Exception:
            logger.warning(
                "역인용 조회 실패 - CITED_BY 간선 없이 진행합니다.", exc_info=True
            )
            return {}

        result: dict[str, list[str]] = {}
        for cited, citing in rows:
            result.setdefault(cited, []).append(citing)
        return result

    def _fetch_similars(self, ids: Iterable[str]) -> dict[str, list[tuple[str, float]]]:
        """Kùzu 유사도 이웃. 점수 내림차순으로 잘라 상위 이웃을 보존합니다."""
        result: dict[str, list[tuple[str, float]]] = {}

        for node in sorted(ids):
            try:
                result[node] = self._query_similars(node)
            except Exception:
                logger.warning("유사도 조회 실패: %s", node, exc_info=True)
                result[node] = []

        return result

    def _query_similars(self, node_id: str) -> list[tuple[str, float]]:
        score_col = self._kuzu_similarity_score_column

        if score_col:
            query = (
                "MATCH (a:Paper {id: $id})-[e:SIMILAR_TO]-(b:Paper) "
                f"RETURN b.id, e.{score_col} "
                f"ORDER BY e.{score_col} DESC, b.id LIMIT {self.SIMILAR_LIMIT}"
            )
            try:
                return self._drain(self._kuzu_conn.execute(query, {"id": node_id}))
            except Exception:
                logger.warning(
                    "SIMILAR_TO.%s 컬럼을 읽을 수 없어 점수 없이 조회합니다.",
                    score_col,
                )
                self._kuzu_similarity_score_column = None

        query = (
            "MATCH (a:Paper {id: $id})-[e:SIMILAR_TO]-(b:Paper) "
            f"RETURN b.id ORDER BY b.id LIMIT {self.SIMILAR_LIMIT}"
        )
        return self._drain(self._kuzu_conn.execute(query, {"id": node_id}))

    @staticmethod
    def _drain(result) -> list[tuple[str, float]]:
        """Kùzu QueryResult 를 끝까지 소비하고 닫습니다."""
        rows: list[tuple[str, float]] = []
        try:
            while result.has_next():
                row = result.get_next()
                neighbor = row[0]
                if not neighbor:
                    continue
                score = float(row[1]) if len(row) > 1 and row[1] is not None else 0.0
                rows.append((neighbor, score))
        finally:
            close = getattr(result, "close", None)
            if callable(close):
                close()
        return rows