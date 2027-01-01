#!/usr/bin/env python3
"""Pont minimal entre Candidature et la bibliothèque JobSpy (https://github.com/speedyapply/JobSpy).

Lit UNE requête JSON sur l'entrée standard, appelle jobspy.scrape_jobs puis écrit la liste des offres en JSON sur la sortie standard.
Aucune limite ajoutée ici : JobSpy applique les siennes. Erreur -> {"error": "..."} et code de sortie 1.
"""
import json
import sys

ALLOWED_SITES = {"indeed", "linkedin", "hellowork", "glassdoor", "zip_recruiter"}
FIELDS = ["id", "site", "job_url", "job_url_direct", "title", "company", "location", "date_posted", "job_type",
          "interval", "min_amount", "max_amount", "currency", "is_remote", "description", "skills"]


def clean(v):
    try:
        import math
        if v is None or (isinstance(v, float) and math.isnan(v)):
            return None
    except Exception:
        pass
    if hasattr(v, "isoformat"):
        return v.isoformat()
    if isinstance(v, (list, tuple, set)):
        return [clean(x) for x in v]
    if isinstance(v, (str, int, float, bool)):
        return v
    return str(v)


def handle(line):
    try:
        req = json.loads(line)
        sites = [s for s in req.get("sites", []) if s in ALLOWED_SITES] or ["indeed"]
        from jobspy import scrape_jobs  # noqa: PLC0415

        kwargs = dict(
            site_name=sites,
            search_term=str(req.get("search_term", ""))[:200],
            location=str(req.get("location", ""))[:100],
            country_indeed="France",
            description_format="markdown",
            verbose=0,
        )
        if req.get("results_wanted"):
            kwargs["results_wanted"] = int(req["results_wanted"])
        if req.get("hours_old"):
            kwargs["hours_old"] = int(req["hours_old"])
        if req.get("distance"):
            kwargs["distance"] = int(req["distance"])
        df = scrape_jobs(**kwargs)
        out = []
        for rec in df.to_dict(orient="records") if df is not None else []:
            out.append({k: clean(rec.get(k)) for k in FIELDS})
        return {"jobs": out}
    except Exception as e:  # noqa: BLE001
        return {"error": f"{type(e).__name__}: {e}"[:300]}


def main():
    # Une requête JSON PAR LIGNE en entrée, une réponse JSON par ligne en sortie : JobSpy (et pandas) ne sont chargés qu'une fois
    # par processus, ce qui évite plusieurs secondes de démarrage à chaque mot-clé. Une requête seule (sans retour à la ligne) fonctionne aussi.
    failed = False
    for line in sys.stdin:
        if not line.strip():
            continue
        res = handle(line)
        failed = failed or "error" in res
        sys.stdout.write(json.dumps(res, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    if failed:
        sys.exit(1)


if __name__ == "__main__":
    main()
