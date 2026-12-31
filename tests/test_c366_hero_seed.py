"""Regression checks for the canonical C366 hero seed. No database writes."""
import json
import re
import unittest
from pathlib import Path

DATA = Path(__file__).resolve().parents[1] / "data"


def load(name):
    return json.loads((DATA / (name + ".json")).read_text(encoding="utf8"))


def cumulative(bands, level):
    last = total = 0
    for band in bands:
        assert band["from_level"] == last + 1
        assert band["to_level"] >= band["from_level"] and band["factor"] >= 0
        last = band["to_level"]
        total += max(0, min(level, last) - max(2, band["from_level"]) + 1) * band["factor"]
    assert last == 99
    return total


class HeroSeed(unittest.TestCase):
    def test_hero_references(self):
        catalog = load("c310_stat_engine_v2_profiles")["skill_scaling"]
        curves = catalog["hero_reference_curves"]
        heroes = load("heroes")
        self.assertEqual(len(heroes), 10)
        self.assertEqual({hero["id"] for hero in heroes}, set(curves))
        for hero in heroes:
            ref = curves[hero["id"]]
            self.assertEqual(hero["formula_version"], 2)
            self.assertEqual(ref["profession_id"], hero["profession_id"])
            self.assertEqual(ref["budget_atk_curve"], curves["hero_5"]["budget_atk_curve"])
            self.assertGreaterEqual(hero["attributes"]["attack_speed"], 10)
            cumulative(hero["balance_x"], 99)
            cumulative(hero["balance_stats"]["move_speed"], 99)
            for stat in ("atk", "hp", "def", "attack_speed"):
                for level in range(1, 100):
                    actual = hero["attributes"][stat] + hero["level_up_stats"][stat] * cumulative(hero["balance_stats"][stat], level)
                    expected = ref["base"][stat] + ref["growth"][stat] * cumulative(ref["balance_stats"][stat], level)
                    self.assertEqual(round(actual, 4), round(expected, 4), (hero["id"], stat, level))

    def test_basic_attack(self):
        basic = next(s for s in load("skills") if s["id"] == "hero_basic_attack")
        self.assertEqual(basic["scaling_config"]["mode"], "atk_only")
        self.assertEqual(basic["levels"][0]["stats"]["damage_pct"], 75)

    def test_descriptions(self):
        heroes = {h["id"]: h for h in load("heroes")}
        skills = [s for s in load("skills") if re.fullmatch(r"hero_[1-5]_skill_[1-4]", s["id"])]
        self.assertEqual(len({s["id"] for s in skills}), 20)
        for skill in skills:
            config = skill["scaling_config"]
            self.assertEqual(config["mode"], "weighted")
            self.assertEqual(config["profession_id"], heroes[skill["id"][:6]]["profession_id"])
            self.assertEqual(len(skill["levels"]), 5)
            for level in skill["levels"]:
                values = list(level["stats"].values())
                for effect in level.get("effects", []):
                    values.extend(effect.values())
                for key in ("description_rows", "ui_description_rows"):
                    text = " ".join(level[key])
                    for number in re.findall(r"([\d.]+)% (?:skill power|sức mạnh kỹ năng)", text):
                        self.assertIn(float(number), values, (skill["id"], level["level"]))
                if skill["id"] == "hero_1_skill_4":
                    self.assertIn(str(level["stats"]["damage_pct"]) + "%", level["ui_description_rows"][0])


if __name__ == "__main__":
    unittest.main()
