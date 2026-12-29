"""Command line: python -m tereflow_oracle <command>."""
from __future__ import annotations
import argparse
import json
import os
import re
import secrets
import sys
import time
from pathlib import Path

import requests

from .config import load_env, need
from . import db, analytics, opportunity, dashboard, ords
from .ingest import Ingestor, ISO3_M49, default_years, incremental_years
from .comtrade import Comtrade

ROOT = Path(__file__).resolve().parents[2]


def active_countries(conn) -> list[str]:
    cur = conn.cursor()
    # The admin switch (app_entities.is_active) is the only one; tf_country just holds the trade-side country list.
    cur.execute("""SELECT c.iso3 FROM tf_country c WHERE EXISTS
                   (SELECT 1 FROM app_entities e WHERE e.iso3 = c.iso3 AND e.kind = 'country' AND e.is_active = 1)
                   ORDER BY c.iso3""")
    return [r[0] for r in cur]


def cmd_sync_countries(conn, _a):
    """Copy active countries from the Cloudflare D1 registry into Oracle (read only on D1)."""
    toml = (ROOT / "wrangler.toml").read_text()
    dbid = re.search(r'database_id\s*=\s*"([^"]+)"', toml).group(1)
    acct = os.environ.get("CLOUDFLARE_ACCOUNT_ID") or re.search(r'account_id\s*=\s*"([^"]+)"', toml).group(1)
    r = requests.post(f"https://api.cloudflare.com/client/v4/accounts/{acct}/d1/database/{dbid}/query",
                      headers={"Authorization": f"Bearer {need('CLOUDFLARE_API_TOKEN')}"},
                      json={"sql": "SELECT iso3, name, slug, is_active FROM entities WHERE kind='country' AND iso3 IS NOT NULL"},
                      timeout=60)
    r.raise_for_status()
    rows = r.json()["result"][0]["results"]
    cur = conn.cursor()
    n = 0
    for x in rows:
        if x["iso3"] not in ISO3_M49:
            continue
        cur.execute("""MERGE INTO tf_country t USING (SELECT :i i FROM dual) s ON (t.iso3 = s.i)
          WHEN MATCHED THEN UPDATE SET name=:nm, slug=:sg, is_active=:ac, m49=:m, synced_at=SYSTIMESTAMP
          WHEN NOT MATCHED THEN INSERT (iso3, m49, name, slug, is_active) VALUES (:i, :m, :nm, :sg, :ac)""",
                    dict(i=x["iso3"], nm=x["name"], sg=x["slug"], ac=int(x["is_active"] or 0), m=ISO3_M49[x["iso3"]]))
        n += 1
    conn.commit()
    print(f"synced {n} countries from D1")


def cmd_create_app_user(conn, _a):
    """Create the least-privilege application login and store its password in .env."""
    cur = conn.cursor()
    cur.execute("SELECT COUNT(*) FROM all_users WHERE username = 'TEREFLOW_APP'")
    if cur.fetchone()[0]:
        print("TEREFLOW_APP already exists")
        return
    pw = "Tf" + secrets.token_urlsafe(18).replace("-", "x").replace("_", "y") + "#9"
    cur.execute(f'CREATE USER tereflow_app IDENTIFIED BY "{pw}" QUOTA UNLIMITED ON DATA')
    cur.execute("GRANT CREATE SESSION TO tereflow_app")
    for obj in ("tf_country", "tf_ingest_run", "tf_comtrade_availability", "tf_ingest_state", "tf_ingest_error",
                "tf_trade_facts", "tf_trade_stage", "tf_product_metrics", "tf_opportunity", "tf_dashboard_cache"):
        cur.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON {obj} TO tereflow_app")
    for v in ("v_sandbox_product_totals", "v_market_share", "v_world_reconciliation"):
        cur.execute(f"GRANT SELECT ON {v} TO tereflow_app")
    envf = ROOT / ".env"
    envf.write_text(envf.read_text().rstrip("\n") + f"\nORACLE_APP_USER=tereflow_app\nORACLE_APP_PASSWORD={pw}\n")
    print("created TEREFLOW_APP; credentials appended to .env")


def run_resilient(ing, a, countries, years, tries: int = 4):
    """Run an ingest, and if the database drops the connection (DPY-4011 and friends) reconnect and carry on.

    Finished country-years are skipped on a rerun, so retrying costs nothing already done."""
    import oracledb
    for attempt in range(1, tries + 1):
        try:
            return ing.run(countries, years)
        except oracledb.Error as e:
            if attempt == tries:
                raise
            print(f"database connection lost ({str(e)[:80]}); reconnecting, attempt {attempt + 1} of {tries}")
            time.sleep(15 * attempt)
            ing.conn = db.connect(app=a.app)


def cmd_ingest(conn, a):
    countries = [c.upper() for c in a.country] or active_countries(conn)
    if not countries:
        sys.exit("No active countries in Oracle. Run sync-countries or pass --country.")
    client = Comtrade(pace_s=float(os.environ.get("TEREFLOW_CALL_PACE_MS", "1200")) / 1000)
    ing = Ingestor(conn, client, force=a.force, dry_run=a.dry_run)
    if a.incremental:
        # The closed base years rarely change, so a routine run only fills gaps in the base and then follows the current year.
        s = None
        for c in countries:
            yrs = incremental_years(conn, c, a.base_years)
            print(f"{c}: incremental years {yrs}")
            r = run_resilient(ing, a, [c], yrs)
            if s is None:
                s = r
            else:
                s.success += r.success; s.skipped += r.skipped; s.no_data += r.no_data
                s.failed += r.failed; s.rows += r.rows
                s.stopped_on_rate_limit = s.stopped_on_rate_limit or r.stopped_on_rate_limit
    else:
        s = run_resilient(ing, a, countries, a.years or default_years(a.years_back))
    print(f"run {s.run_id}: {s.status} success={s.success} skipped={s.skipped} no_data={s.no_data} failed={s.failed} rows={s.rows:,}")
    if not a.dry_run and s.status in ("SUCCESS", "PARTIAL") and not a.no_analytics:
        for c in countries:
            print(f"metrics {c}: {analytics.refresh_metrics(conn, c):,} products")
            if c in opportunity.CONFIG:
                print(f"opportunities {c}: {opportunity.refresh_opportunities(conn, c):,} scored")
            print(f"dashboard {c}: {dashboard.refresh_dashboard(conn, c)} payloads cached")
    sys.exit(0 if s.status in ("SUCCESS",) else 2)


def cmd_worldbank(conn, a):
    from . import worldbank
    countries = [c.upper() for c in a.country] or [r[0] for r in conn.cursor().execute(
        "SELECT iso3 FROM app_entities WHERE kind = 'country' AND is_active = 1 AND iso3 IS NOT NULL ORDER BY iso3")]
    n = worldbank.load(conn, countries, a.from_year, a.dry_run, map_path=a.map)
    print(f"{n:,} observations for {len(countries)} countries")


def cmd_forecast(conn, a):
    from . import forecast
    flows = ["X", "M"] if a.flow == "both" else [a.flow]
    if a.cmd == "forecast-run":
        print(f"{forecast.cmd_run(conn, flows):,} forecasts written")
        return
    for r in forecast.cmd_eval(conn, flows, Path(a.out) if Path(a.out).is_absolute() else ROOT / a.out):
        print(json.dumps(r) if "error" in r else f"{r['flow']}: AUC model {r['auc_model']} vs momentum {r['auc_momentum']}; top-10% precision {r['precision_top10_model']} vs {r['precision_top10_momentum']} (base {r['base_rate_test']})")


def cmd_ingest_monthly(conn, a):
    from . import monthly, national
    years = a.years or default_years(6)
    client = None
    for c in [x.upper() for x in a.country] or active_countries(conn):
        # The UK has its own monthly source; every other country comes from Comtrade.
        if c in national.registry() and hasattr(national.registry()[c], "fetch_monthly"):
            print(c, monthly.ingest_monthly(conn, c, years))
            continue
        client = client or Comtrade(pace_s=float(os.environ.get("TEREFLOW_CALL_PACE_MS", "1200")) / 1000)
        res = monthly.ingest_monthly_comtrade(conn, client, c, years)
        print(c, res)
        if res.get("stopped_on_rate_limit"):
            break


def cmd_ingest_tariffs(conn, a):
    from . import tariffs
    client = tariffs.Wits(max_calls=a.max_calls)
    products = a.products or ["180100", "080131", "151590", "090111", "100630", "120740", "100590", "071410", "151110"]
    years = a.years or [2021, 2022, 2023]
    for c in [x.upper() for x in a.reporter]:
        # A long slow run can outlive the database connection, so each reporter gets a fresh one.
        conn = db.connect(app=a.app)
        res = tariffs.load_tariffs(conn, client, c, products, years)
        print(c, res)
        if res.get("budget_used"):
            break


def cmd_build_kb(conn, a):
    from . import kb
    names = kb.load_names(conn)
    trade = kb.load_trade(conn, kb.C)
    sql = kb.to_sql(kb.C, names, trade)
    from pathlib import Path
    Path(a.out).write_text(sql, encoding="utf-8", newline="\n")
    counts: dict[str, int] = {}
    for r in kb.C:
        k = kb.assess(r, names, trade)["confidence"]
        counts[k] = counts.get(k, 0) + 1
    print(f"wrote {len(kb.C)} relationships to {a.out}: {counts}")


def cmd_analytics(conn, a):
    """Refresh metrics, opportunities and dashboards per country. A dropped connection reconnects and retries that country."""
    import oracledb
    countries = [x.upper() for x in a.country] or active_countries(conn)
    failed = []
    for c in countries:
        for attempt in range(1, 4):
            try:
                print(f"metrics {c}: {analytics.refresh_metrics(conn, c):,} products")
                if c in opportunity.CONFIG:
                    print(f"opportunities {c}: {opportunity.refresh_opportunities(conn, c):,} scored")
                print(f"dashboard {c}: {dashboard.refresh_dashboard(conn, c)} payloads cached")
                break
            except oracledb.Error as e:
                print(f"{c}: database error ({str(e)[:80]}), attempt {attempt} of 3")
                if attempt == 3:
                    failed.append(c)
                    break
                time.sleep(10 * attempt)
                conn = db.connect(app=a.app)
    if failed:
        print(f"analytics failed for: {', '.join(failed)}")
        sys.exit(2)


def cmd_define_ords(conn, _a):
    """Create or refresh the ORDS modules and OAuth clients; write the Worker settings to .env."""
    ords.define_module(conn)
    client_id, secret = ords.define_security(conn)
    ords.define_app_module(conn)
    app_id, app_secret = ords.define_app_security(conn)
    envf = ROOT / ".env"
    text = envf.read_text()
    host = os.environ.get("ORACLE_ORDS_HOST", "qfrucfvqrp17bzk-tereflow.adb.us-ashburn-1.oraclecloudapps.com")
    for k, v in (("ORACLE_ORDS_URL", f"https://{host}/ords/admin"), ("ORACLE_CLIENT_ID", client_id), ("ORACLE_CLIENT_SECRET", secret),
                 ("ORACLE_APP_CLIENT_ID", app_id), ("ORACLE_APP_CLIENT_SECRET", app_secret)):
        if f"\n{k}=" not in "\n" + text:
            text = text.rstrip("\n") + f"\n{k}={v}\n"
    envf.write_text(text)
    print("ORDS modules and OAuth clients defined; ORACLE_ORDS_URL, ORACLE_CLIENT_ID/SECRET and ORACLE_APP_CLIENT_ID/SECRET are in .env")


def cmd_status(conn, _a):
    cur = conn.cursor()
    cur.execute("""SELECT reporter_iso3, year, flow, classification_level, status, records, retry_count, TO_CHAR(updated_at,'YYYY-MM-DD HH24:MI')
                   FROM tf_ingest_state ORDER BY reporter_iso3, year DESC, flow""")
    for r in cur:
        print(*r, sep="\t")


def cmd_check(conn, _a):
    cur = conn.cursor()
    cur.execute("SELECT banner FROM v$version WHERE banner LIKE 'Oracle%'")
    print(cur.fetchone()[0])


def main(argv=None):
    load_env()
    p = argparse.ArgumentParser(prog="tereflow_oracle")
    p.add_argument("--app", action="store_true", help="use the least-privilege app login")
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("migrate", "sync-countries", "create-app-user", "status", "check", "define-ords"):
        sub.add_parser(name)
    i = sub.add_parser("ingest")
    i.add_argument("--country", nargs="*", default=[])
    i.add_argument("--years", nargs="*", type=int)
    i.add_argument("--years-back", type=int, default=int(os.environ.get("TEREFLOW_YEARS_BACK", "4")))
    i.add_argument("--force", action="store_true")
    i.add_argument("--dry-run", action="store_true")
    i.add_argument("--no-analytics", action="store_true")
    i.add_argument("--incremental", action="store_true", help="fill gaps in the base years, then only the current year")
    i.add_argument("--base-years", type=int, default=5)
    wbp = sub.add_parser("worldbank", help="load World Bank country indicators")
    wbp.add_argument("--country", nargs="*", default=[])
    wbp.add_argument("--from-year", type=int, default=2005)
    wbp.add_argument("--dry-run", action="store_true")
    wbp.add_argument("--map", default=None, help="indicator map JSON (default data/worldbank_map.json)")
    for fname in ("forecast-eval", "forecast-run"):
        fp = sub.add_parser(fname)
        fp.add_argument("--flow", choices=["X", "M", "both"], default="both")
        fp.add_argument("--out", default="reports")
    mo = sub.add_parser("ingest-monthly")
    mo.add_argument("--country", nargs="*", default=[], help="default: every active country")
    mo.add_argument("--years", nargs="*", type=int)
    tf = sub.add_parser("ingest-tariffs")
    tf.add_argument("--reporter", nargs="+", required=True)
    tf.add_argument("--products", nargs="*")
    tf.add_argument("--years", nargs="*", type=int)
    tf.add_argument("--max-calls", type=int, default=60)
    kbp = sub.add_parser("build-kb")
    kbp.add_argument("--out", default="kb-seed.sql")
    an = sub.add_parser("analytics")
    an.add_argument("--country", nargs="*", default=[])
    ix = sub.add_parser("index-products")
    ix.add_argument("--country", nargs="*", default=[])
    sd = sub.add_parser("sync-index-d1")
    cs = sub.add_parser("create-app-schema")
    cs.add_argument("--prefix", default="app_")
    cs.add_argument("--drop", action="store_true")
    sub.add_parser("export-app-tables")
    cr = sub.add_parser("ingest-credit", help="fetch, store, analyse sectoral credit (Bank of Ghana and IMF); safe to re-run")
    cr.add_argument("--country", nargs="*", default=[], help="ISO3 codes (default: every active country)")
    cr.add_argument("--source", choices=["all", "bog", "imf", "file"], default="all")
    cr.add_argument("--file", nargs="+", default=[], metavar="XLSX", help="load a country's sector credit from a filled Tereflow workbook (see credit-template); the whole file is refused if any cell is wrong")
    cr.add_argument("--dry-run", action="store_true", help="with --file: check the workbook and report, without touching the database")
    cr.add_argument("--backfill", action="store_true", help="also keep a fresh raw copy of every response")
    cr.add_argument("--series", default=None, help="only this series id or mnemonic")
    cr.add_argument("--analyse-only", action="store_true", help="recalculate from stored observations, no fetching")
    cr.add_argument("--trigger", choices=["schedule", "manual", "admin"], default="manual")
    ct = sub.add_parser("credit-template", help="write the empty Excel workbook for adding a country's sector credit")
    ct.add_argument("--out", default="tereflow-credit-template.xlsx")
    cc = sub.add_parser("credit-check", help="check a filled workbook without touching the database")
    cc.add_argument("files", nargs="+")
    pi = sub.add_parser("product-intel", help="compute demand, supply, concentration, competitiveness and pressure indicators per HS6 product")
    pi.add_argument("--hs", help="one HS6 code")
    pi.add_argument("--prefix", help="only products whose code starts with this")
    pi.add_argument("--limit", type=int, help="stop after this many products")
    pi.add_argument("--dry-run", action="store_true", help="compute and print, write nothing")
    pi.add_argument("--init", action="store_true", help="create the tables first")
    ag = sub.add_parser("agent", help="assistant data: create tables, compute trade corridors, build the knowledge index (embeddings via the Worker)")
    ag.add_argument("--init", action="store_true", help="create the assistant tables")
    ag.add_argument("--corridors", action="store_true", help="compute corridor and country briefs from the stored trade facts")
    ag.add_argument("--index", action="store_true", help="embed the knowledge documents and product names into the vector table")
    ag.add_argument("--dry-run", action="store_true")
    ag.add_argument("--site", default=None, help="site base URL for embeddings (default PUBLIC_SITE_URL or https://tereflow.tiwaak.com)")
    ig = sub.add_parser("intel-gravity", help="fit the PPML gravity model per HS chapter and store trade potential vs observed (needs the CEPII file once)")
    io = sub.add_parser("intel-io", help="HS to industry concordance and the FIGARO production network (Leontief) tables")
    io.add_argument("--init", action="store_true", help="create the tables first")
    io.add_argument("--concordance", action="store_true", help="download the UN correspondence tables and map every HS6 product")
    io.add_argument("--mrio", action="store_true", help="download FIGARO, compute direct and total requirements, store them")
    io.add_argument("--year", type=int, help="FIGARO year (default: latest)")
    io.add_argument("--icio", action="store_true", help="check and load OECD ICIO files uploaded in Admin (Product intelligence)")
    io.add_argument("--icio-file", help="check and load one OECD ICIO .zip or .csv from this PC (add --dry-run to only check it)")
    io.add_argument("--dry-run", action="store_true")
    ig.add_argument("--geo", help="path to dist_cepii.xls: load distances into app_pi_geo")
    ig.add_argument("--chapter", action="append", help="only this HS2 chapter (repeatable)")
    ig.add_argument("--dry-run", action="store_true")
    ig.add_argument("--init", action="store_true", help="create the gravity tables first")
    ci = sub.add_parser("credit-init", help="create the credit tables and register the configured series")
    ci.add_argument("--reseed", action="store_true")
    ib = sub.add_parser("ingest-inbox", help="load collector CSVs uploaded through the admin inbox")
    ib.add_argument("--dry-run", action="store_true")
    fl = sub.add_parser("ingest-folder", help="load collector CSVs from a local folder")
    fl.add_argument("folder")
    fl.add_argument("--dry-run", action="store_true")
    cp = sub.add_parser("copy-app-data")
    cp.add_argument("--prefix", default="app_")
    sd.add_argument("--force", action="store_true")
    sd.add_argument("--max-writes", type=int, default=20000, help="refuse to write more than about this many D1 rows")
    a = p.parse_args(argv)
    if a.cmd == "credit-template":
        from . import credit, credit_file
        print("wrote", credit_file.write_template(a.out, credit.load_config()))
        return
    if a.cmd == "credit-check" or (a.cmd == "ingest-credit" and a.file and a.dry_run):
        from . import credit_file
        bad = 0
        for f in (a.files if a.cmd == "credit-check" else a.file):
            fp = credit_file.parse_workbook(f)
            if fp.ok:
                n = sum(len([o for o in s.obs if o.value is not None]) for s in fp.series)
                first = min(o.period for s in fp.series for o in s.obs)
                last = max(o.period for s in fp.series for o in s.obs)
                print(f"{fp.filename}: VALID. {fp.country}, {fp.currency}, {fp.frequency}, {len(fp.series)} series, {n:,} values, {first} to {last}")
            else:
                bad += 1
                print(f"{fp.filename}: REFUSED, {len(fp.problems)} problem(s)")
                for pr in fp.problems:
                    print("  " + pr)
            for w in fp.warnings:
                print("  note: " + w)
        sys.exit(1 if bad else 0)
    conn = db.connect(app=a.app)
    if a.cmd == "migrate":
        print("applied:", db.migrate(conn) or "nothing new")
        return
    elif a.cmd == "create-app-schema":
        from . import appschema
        g = appschema.create(conn, prefix=a.prefix, drop=a.drop)
        print(f"created {len(g['tables'])} tables, {len(g['fks'])} foreign keys, {len(g['indexes'])} indexes with prefix {a.prefix}")
        return
    elif a.cmd == "copy-app-data":
        from . import appschema
        counts = appschema.copy_data(conn, prefix=a.prefix)
        print("copied:", {k: v for k, v in counts.items() if v})
        return
    elif a.cmd == "export-app-tables":
        from . import appschema
        (ROOT / "shared" / "app-tables.ts").write_text(appschema.export_tables_ts(), encoding="utf-8", newline="\n")
        print("wrote shared/app-tables.ts")
        return
    elif a.cmd == "intel-io":
        from . import concordance, mrio
        if a.init:
            concordance.create_tables(conn)
            mrio.create_tables(conn)
        if a.concordance:
            concordance.load_sources(conn)
            concordance.build_map(conn, write=not a.dry_run)
        if a.icio or a.icio_file:
            from . import icio
            if a.icio_file:
                try:
                    rep = icio.run_file(conn, a.icio_file, os.path.basename(a.icio_file), write=not a.dry_run)
                    print(json.dumps({"loaded_columns": rep["columns"], "year": rep["meta"]["year"], "balance": rep["meta"]["balance_check"], "validation": rep["meta"]["validation"]}, indent=1))
                except icio.IcioRefused as e:
                    print(f"REFUSED: {e}")
                    sys.exit(2)
            else:
                sys.exit(icio.process_queue(conn, dry_run=a.dry_run))
        if a.mrio:
            r = mrio.run(conn, year=a.year, write=not a.dry_run)
            print(json.dumps(r["meta"]["validation"], indent=1))
        return
    elif a.cmd == "agent":
        from . import agent_data, agent_index
        if a.init:
            agent_data.create_tables(conn)
        if a.corridors:
            payloads = agent_data.build_corridors(conn)
            if a.dry_run:
                import json as _j
                print(_j.dumps(payloads.get(("GHA", "NGA")), indent=1)[:6000])
                print(f"{len(payloads)} payloads (dry run, nothing stored)")
            else:
                print(f"{agent_data.store_corridors(conn, payloads)} corridor and country briefs stored")
        if a.index:
            agent_index.run(conn, site=a.site, dry_run=a.dry_run)
        return
    elif a.cmd == "intel-gravity":
        from . import gravity, product_intel
        if a.init:
            gravity.create_tables(conn)
        if a.geo:
            print(f"{gravity.store_geo(conn, gravity.load_geo_file(a.geo))} distance pairs loaded")
        if not a.geo or a.chapter:
            ctx = product_intel.load_context(conn)
            r = gravity.run(conn, ctx["universe"], ctx["latest"], write=not a.dry_run, only=a.chapter)
            print(f"{r['fitted']} chapters fitted, model beats baseline in {r['beats_baseline']}, not fitted: {r['failed']}")
        return
    elif a.cmd == "product-intel":
        from . import product_intel
        if a.init:
            product_intel.create_tables(conn)
        r = product_intel.run(conn, prefix=a.prefix, exact=a.hs, write=not a.dry_run, limit=a.limit)
        if a.dry_run and a.hs:
            print(json.dumps(r["results"].get(a.hs), indent=1))
        print(f"{r['products']} products in {r['seconds']}s")
        return
    elif a.cmd == "credit-init":
        from . import credit, credit_db
        credit_db.create_tables(conn)
        credit_db.seed(conn, credit.load_config(), reseed=a.reseed)
        return
    elif a.cmd == "ingest-credit":
        from . import credit, credit_db
        if a.file:
            r = credit_db.run_files(conn, credit.load_config(), a.file, a.backfill, a.trigger)
            sys.exit(0 if r["status"] in ("success", "partial") else 2)
        r = credit_db.run(conn, credit.load_config(), a.country, a.source, a.backfill, a.trigger, a.series, a.analyse_only)
        sys.exit(0 if r["status"] in ("success", "partial") else 2)
    elif a.cmd == "ingest-folder":
        from . import inbox
        sys.exit(inbox.run_folder(conn, a.folder, dry_run=a.dry_run))
    elif a.cmd == "ingest-inbox":
        from . import inbox
        sys.exit(inbox.run(conn, dry_run=a.dry_run))
    elif a.cmd == "sync-index-d1":
        from . import d1sync
        changed = d1sync.sync(conn, force=a.force, max_writes=a.max_writes)
        print("synced to D1:", changed or "nothing changed")
        return
    elif a.cmd == "index-products":
        n = 0
        for c in [x.upper() for x in a.country] or [r[0] for r in conn.cursor().execute("SELECT reporter_iso3 FROM tf_dashboard_cache WHERE kind = 'products' ORDER BY 1")]:
            feed = dashboard.read_cached(conn, c, "products")
            k = dashboard.refresh_product_index(conn, c, feed)
            print(f"index {c}: {k:,} lines")
            n += k
        print(f"{n:,} lines indexed")
        return
    {"sync-countries": cmd_sync_countries, "create-app-user": cmd_create_app_user, "ingest": cmd_ingest, "forecast-eval": cmd_forecast, "forecast-run": cmd_forecast, "worldbank": cmd_worldbank,
     "analytics": cmd_analytics, "ingest-monthly": cmd_ingest_monthly, "ingest-tariffs": cmd_ingest_tariffs, "build-kb": cmd_build_kb, "status": cmd_status, "check": cmd_check, "define-ords": cmd_define_ords}[a.cmd](conn, a)


if __name__ == "__main__":
    main()

