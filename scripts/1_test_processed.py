"""
목적: DuckDB로 제대로 이식되었나 검사,
전처리된 데이터와 같은 경로에 두고 사용함

"""

import pandas as pd
import duckdb
pd.set_option('display.max_columns', None)

parquet_file = "data/processed/dataset.parquet"
safe_file_path = parquet_file.replace("'", "''")

# query = f"""
#     SELECT * 
#     FROM '{safe_file_path}' 
#     LIMIT 5
# """

# result = duckdb.sql(query).df()

# print(result)

table = duckdb.read_parquet(safe_file_path)

print(table.columns) 
# print(table.types)