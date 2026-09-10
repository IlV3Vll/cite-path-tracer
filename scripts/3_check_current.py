import duckdb

con = duckdb.connect('papers_graph.duckdb')

result = con.execute("SELECT COUNT(*) FROM embeddings_specter2").fetchone()
print(f"현재까지 안전하게 저장된 논문 수: {result[0]}개")