"""Check local P3.13 evidence, expiry, restore selection and projections."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"tools"))
from c277_p313_capacity import project, read


class BackupEvidence(unittest.TestCase):
    def test_pairs(self):
        d = read("P313_PAIRS")["A"]["result"]
        for i, row in enumerate(d["rows"], 1):
            self.assertEqual(row["sessions"], 100*row["age"]+6*i+1)
            self.assertTrue(row["unique_blocks"] > 0 and row["wal_records_bytes"] >= row["fpi_bytes"] > 0)
            self.assertEqual(row["ratio"], row["incr"]["bytes"]/row["full"]["bytes"])
            self.assertTrue(row["incr"]["label"].startswith(row["base"]["label"]+"_"))
            self.assertGreater(row["incr_repo_growth_ex_wal"], row["incr"]["bytes"])
        self.assertEqual(int(d["dr"]["counts"][0]),36525)
        self.assertEqual(d["dr"]["counts"][3],"1")

    def test_cycle(self):
        d = read("P313_CYCLE8")["A"]["result"]
        self.assertEqual(len(d["days"]),25)
        for i,row in enumerate(d["days"]):
            self.assertEqual(row["backup"]["kind"],"incr" if i%8 else "full")
            self.assertEqual(row["chain"],min(i//8,1)*8+i%8+1)
            self.assertEqual(row["history_files"],row["chain"])
        self.assertTrue(d["dr"]["verified"] and d["dr"]["incremental_label"].endswith("I"))
        self.assertEqual(d["archiver"][1],0)
        self.assertTrue(d["cold"]["verified"])
        self.assertEqual(d["cold"]["files"],72)

    def test_projection(self):
        result=project()
        self.assertEqual(result,read("P313_CAPACITY"))
        self.assertEqual(len(result["rows"]),180)
        self.assertEqual(result["proposed_lifecycle"]["Rules"][0]["Expiration"],
                         {"ExpiredObjectDeleteMarker":True})


if __name__=="__main__":
    unittest.main()
