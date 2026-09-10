"""
목적: Aminer Jsonl 데이터셋을 DuckDB의 Parquet으로 변환
, 일회적으로 raw data와 함께 파일에 비치하여 변환 

"""
import duckdb

input_file = "DBLP-Citation-network-V18.jsonl"
output_file = "dataset.parquet"

rel = duckdb.read_json(input_file)

try:
    rel.to_parquet(output_file)      # 최신 버전 (0.10.0 이상)
except AttributeError:
    rel.write_parquet(output_file)   # 일부 구버전

print("변환 완료")