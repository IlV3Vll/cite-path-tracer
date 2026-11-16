import unittest

from app.store import ConversationStore, Turn


class HistoryBudgetTest(unittest.TestCase):
    def setUp(self):
        self.store = ConversationStore()
        for q, a in [("가" * 10, "나" * 10), ("다" * 10, "라" * 10), ("마" * 10, "바" * 10)]:
            self.store.append("u", "c", Turn(q, a))

    def test_no_budget_returns_recent_turns(self):
        self.assertEqual(len(self.store.history("u", "c", 2)), 2)

    def test_budget_drops_oldest_whole_turns(self):
        kept = self.store.history("u", "c", 10, max_chars=45)  # 턴 하나가 20자
        self.assertEqual([t.question[0] for t in kept], ["다", "마"])

    def test_budget_smaller_than_latest_turn_gives_empty(self):
        self.assertEqual(self.store.history("u", "c", 10, max_chars=19), [])

    def test_turn_cap_applies_before_budget(self):
        self.assertEqual(len(self.store.history("u", "c", 1, max_chars=1000)), 1)


if __name__ == "__main__":
    unittest.main()
