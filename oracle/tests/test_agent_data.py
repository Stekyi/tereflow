import math

from tereflow_oracle import agent_data as ad


def test_percentile_ranks_ties_and_missing():
    r = ad.percentile_ranks({"a": 1, "b": 2, "c": 2, "d": 3, "e": None})
    assert r["a"] == 0.0 and r["d"] == 1.0
    assert r["b"] == r["c"] == 0.5
    assert "e" not in r
    assert ad.percentile_ranks({"only": 5}) == {"only": 1.0}
    assert ad.percentile_ranks({}) == {}


def cand(demand, growth, capacity, share):
    return {"demand_usd": demand, "demand_growth_pct": growth, "capacity_usd": capacity, "x_share_pct": share}


def test_rank_candidates_best_on_all_four_comes_first_and_lower_share_is_better():
    c = ad.rank_candidates([cand(10, 5, 10, 20), cand(100, 50, 100, 1), cand(50, 20, 50, 10)])
    assert [x["demand_usd"] for x in c] == [100, 50, 10]
    assert c[0]["fit"] == 1.0 and c[-1]["fit"] == 0.0 and c[0]["fit_terms"] == 4


def test_missing_growth_is_ranked_on_the_terms_it_has():
    c = ad.rank_candidates([cand(100, None, 100, 1), cand(10, 5, 10, 9), cand(50, 20, 50, 5)])
    top = c[0]
    assert top["demand_usd"] == 100 and top["fit_terms"] == 3 and top["fit"] == 1.0


def tot(v, kg=None):
    return [float(v), float(kg if kg is not None else v / 2)]


def base_args(**over):
    a = dict(imp_tot={("Y", 2025): tot(50e6), ("Y", 2022): tot(25e6)}, exp_tot={("X", 2025): tot(20e6), ("X", 2022): tot(10e6)},
             imp_from={("Y", "X", 2025): 1e6}, exp_to={}, sup_hhi={"Y": 0.3}, L=2025, B=2022)
    a.update(over)
    return a


def run(**over):
    a = base_args(**over)
    return ad.pair_candidate("090111", "Y", "X", a["imp_tot"], a["exp_tot"], a["imp_from"], a["exp_to"], a["sup_hhi"], a["L"], a["B"])


def test_a_clean_candidate_has_hand_checked_figures():
    c = run()
    assert c["demand_usd"] == 50e6 and c["capacity_usd"] == 20e6
    assert math.isclose(c["demand_growth_pct"], 100.0) and math.isclose(c["capacity_growth_pct"], 100.0)
    assert math.isclose(c["x_share_pct"], 2.0)
    assert c["flags"] == ["already_trading"]


def test_floors_exclude_small_demand_and_small_capacity():
    assert run(imp_tot={("Y", 2025): tot(4e6)}) is None
    assert run(exp_tot={("X", 2025): tot(1e6)}) is None


def test_net_importer_is_not_treated_as_capacity():
    assert run(imp_tot={("Y", 2025): tot(50e6), ("Y", 2022): tot(25e6), ("X", 2025): tot(25e6)}) is None


def test_entrenched_supplier_is_excluded():
    assert run(imp_from={("Y", "X", 2025): 13e6}) is None            # 26 percent of Y's imports


def test_exporter_report_used_when_importer_report_missing():
    c = run(imp_from={}, exp_to={("X", "Y", 2025): 5e6})
    assert math.isclose(c["x_share_pct"], 10.0) and c["bilateral_usd"] == 5e6


def test_no_base_year_and_volatile_growth_are_flagged():
    c = run(imp_tot={("Y", 2025): tot(50e6)})
    assert "no_base_year" in c["flags"] and c["demand_growth_pct"] is None
    c = run(imp_tot={("Y", 2025): tot(50e6), ("Y", 2022): tot(10e6)})
    assert "volatile_growth" in c["flags"]


def test_corridor_payload_shapes_and_limits():
    cands = [ad.pair_candidate("090111", "Y", "X", base_args()["imp_tot"], base_args()["exp_tot"], base_args()["imp_from"], {}, {"Y": 0.3}, 2025, 2022)]
    p = ad.corridor_payload("X", "Y", 2022, 2025, cands, [("090111", 1e6, 5e5)], {("X", "Y", 2025): 1e6, ("X", "Y", 2022): 5e5}, {("X", "Y", 2025): {"importer"}},
                            {"090111": "Coffee"}, {("X", "Y"): {"distance_km": 1000}})
    assert p["opportunities"][0]["name"] == "Coffee" and p["bilateral"]["growth_pct"] == 100.0 and p["geo"]["distance_km"] == 1000
    assert p["bilateral"]["reported_by"] == ["importer"] and any("tariff" in s.lower() for s in p["limits"])


def test_chunk_markdown_keeps_heading_trail_and_splits_long_sections():
    text = "# App\n\nintro line that is long enough to keep as its own chunk of text here.\n\n## Finance\n\n" + ("A paragraph about credit. " * 30 + "\n\n") * 3 + "## Tiny\n\nx\n"
    ch = ad.chunk_markdown(text, "docs", "/guide")
    assert ch[0]["title"] == "App" and any(c["title"] == "App > Finance" for c in ch)
    assert sum(1 for c in ch if c["title"] == "App > Finance") >= 2
    assert all(len(c["body"]) <= ad.MAX_CHUNK + 500 for c in ch)
    assert not any(c["title"].endswith("Tiny") for c in ch)           # too short to keep


def test_chunk_ids_are_stable_and_hash_changes_with_text():
    a = ad.with_hash([{"source": "docs", "ref": "t#0", "title": "t", "body": "one"}])[0]
    b = ad.with_hash([{"source": "docs", "ref": "t#0", "title": "t", "body": "two"}])[0]
    assert a["id"] == b["id"] and a["hash"] != b["hash"]
