import kuzu
import os
from dotenv import load_dotenv

# 1. .env 파일 로드 (환경변수 세팅)
load_dotenv()

# 2. 환경 변수에서 DB 경로 가져오기 (설정 안 되어있으면 기본값 './kuzu_db' 사용)
KUZU_DB_PATH = os.getenv("KUZU_DB_PATH", "./kuzu_db")

def print_table_schema(table_name: str = "Paper"):
    # DB 폴더 존재 여부 1차 확인
    if not os.path.exists(KUZU_DB_PATH):
        print(f"❌ DB 경로를 찾을 수 없습니다: {KUZU_DB_PATH}")
        return

    try:
        # DB 접속
        kuzu_db = kuzu.Database(KUZU_DB_PATH)
        kuzu_conn = kuzu.Connection(kuzu_db)

        # 1. 테이블의 속성(칼럼) 정보 가져오기
        query = f"CALL table_info('{table_name}') RETURN *"
        result = kuzu_conn.execute(query)
        
        print(f"=== [{table_name}] 테이블 칼럼 목록 ===")
        
        # 2. 결과 출력 (property_id, name, type, primary key 여부)
        count = 0
        while result.has_next():
            row = result.get_next()
            col_name = row[1]
            col_type = row[2]
            is_primary = " (PRIMARY KEY)" if row[3] else ""
            
            print(f"- {col_name} : {col_type}{is_primary}")
            count += 1
            
        if count == 0:
            print("⚠️ 속성이 비어있습니다.")

    except RuntimeError as e:
        # Kùzu DB에서 테이블을 찾지 못했을 때의 에러 처리
        print(f"⚠️ 에러 발생: '{table_name}' 테이블이 존재하지 않거나 읽을 수 없습니다.")
        print(f"상세 에러: {e}")
        
        # 보너스: 어떤 테이블들이 있는지 전체 목록 출력 유도
        print("\n💡 현재 DB에 존재하는 테이블 목록을 확인합니다...")
        try:
            res_tables = kuzu_conn.execute("CALL show_tables() RETURN *")
            while res_tables.has_next():
                r = res_tables.get_next()
                print(f" - {r[1]} (Type: {r[2]})")
        except:
            pass

    except Exception as e:
        print(f"❌ 알 수 없는 오류: {e}")

if __name__ == "__main__":
    print(f"📁 타깃 DB 경로: {KUZU_DB_PATH}")
    print_table_schema("Paper")
    
    # 팁: 간선 테이블(예: SIMILAR_TO)의 스키마를 보고 싶다면 아래 주석을 해제하세요
    # print_table_schema("SIMILAR_TO")