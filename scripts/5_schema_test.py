import duckdb

sample_file = "data/processed/embeddings_chunks/embedding_part_0081.parquet"
original_file = "data/processed/dataset.parquet"

print("=== [디버깅] 파일 읽기 테스트 ===")
con = duckdb.connect(database=':memory:')

try:
    print("\n1. 임베딩 파일 스키마:")
    print(con.query(f"DESCRIBE SELECT * FROM read_parquet('{sample_file}')").df())
except Exception as e:
    print(f"❌ 임베딩 파일 읽기 실패: {e}")

try:
    print("\n2. 원본 데이터 파일 스키마:")
    print(con.query(f"DESCRIBE SELECT * FROM read_parquet('{original_file}')").df())
except Exception as e:
    print(f"❌ 원본 파일 읽기 실패: {e}")