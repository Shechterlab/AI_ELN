"""A stand-in for Europe PMC and Crossref: four papers, one of them open access. Nothing here is a real paper."""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

JATS = """<?xml version="1.0"?><!DOCTYPE article><article xmlns:xlink="http://www.w3.org/1999/xlink"><front><article-meta>
<history><date date-type="received"><day>3</day><month>2</month><year>2021</year></date><date date-type="accepted"><day>14</day><month>11</month><year>2021</year></date></history>
<abstract><p>Not repeated.</p></abstract></article-meta></front>
<body><sec><title>Results</title><p>Retention rose <italic>in vitro</italic> (<xref ref-type="fig" rid="f1">Figure 1</xref>).</p>
<fig id="f1"><label>Figure 1.</label><caption><title>Retention of SNRPB.</title><p>(A) Blot. n = 3.</p></caption><graphic xlink:href="x"/></fig></sec>
<sec sec-type="materials|methods"><title>Materials and methods</title><sec><title>Cell fractionation</title><p>Cells were lysed in 10 mM Tris, 1.5 mM MgCl<sub>2</sub> for 10 min &amp; spun at 1,500 &#215; g.</p>
<p>Pellets were washed twice.</p></sec><sec><title>Western blotting</title><p>Blots were probed with anti-SNRPB.</p></sec></sec>
<sec sec-type="data-availability"><title>Data availability</title><p>Data are at GEO.</p></sec></body>
<back><ref-list><ref><mixed-citation>Someone A. Earlier paper.</mixed-citation></ref></ref-list></back></article>"""


def person(name):
    last, first = name.split()
    return {"fullName": f"{last} {first[0]}", "lastName": last, "firstName": first}


def paper(pmid, doi, title, people, year, **more):
    return {"id": pmid, "source": "MED", "pmid": pmid, "doi": doi, "title": title + ".", "authorList": {"author": [person(p) for p in people]},
            "journalInfo": {"volume": "11", "yearOfPublication": year, "journal": {"title": "Journal of Tests"}}, "pageInfo": "e1",
            "abstractText": "<h4>Background</h4>We tested H<sub>2</sub>O at 10<sup>-3</sup> M.", "firstPublicationDate": f"{year}-01-05", "inEPMC": "N", **more}


PAPERS = [
    paper("11111111", "10.5555/open.1", "SNRPB stays on chromatin", ["Tester Ana", "Second Bo"], 2022, pmcid="PMC900001", inEPMC="Y", license="cc by"),
    paper("22222222", "10.5555/closed.2", "A closed paper, with a comma: and a colon", ["Tester Ana"], 2022),
    paper("33333333", "10.5555/gone.3", "A withdrawn paper", ["Reader Cy"], 2020, pubTypeList={"pubType": ["Journal Article", "Retracted Publication"]}),
]
CROSSREF = {"10.5555/chem.4": {"title": ["A chemistry paper"], "type": "journal-article", "DOI": "10.5555/chem.4", "author": [{"family": "Chemist", "given": "Di E."}],
                               "container-title": ["J. Tests"], "issued": {"date-parts": [[1994, 7]]}, "volume": "9", "page": "1-3"}}


class Service:
    """`with Service() as s:` s.url is the address, s.asked every request it got."""

    def __enter__(self):
        asked = self.asked = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                url = urlparse(self.path)
                asked.append((self.path, dict(self.headers)))
                code, body = 404, b"{}"
                if url.path == "/europepmc/search":
                    q = parse_qs(url.query)["query"][0].lower()
                    hits = [p for p in PAPERS if q in (f'doi:"{p["doi"]}"', f"ext_id:{p['pmid']} and src:med", f"pmcid:{p.get('pmcid', '-').lower()}")]
                    code, body = 200, json.dumps({"resultList": {"result": hits}}).encode()
                elif url.path == "/europepmc/PMC900001/fullTextXML":
                    code, body = 200, JATS.encode()
                elif url.path.startswith("/crossref/") and unquote(url.path[10:]) in CROSSREF:
                    code, body = 200, json.dumps({"message": CROSSREF[unquote(url.path[10:])]}).encode()
                self.send_response(code)
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        return self

    def __exit__(self, *a):
        self.server.shutdown()
        self.server.server_close()
