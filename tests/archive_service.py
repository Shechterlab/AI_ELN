"""A stand-in for GEO, ENA, ENCODE, PRIDE and the PDB: one small dataset each. Nothing here is a real dataset.

The tools send https://HOST/PATH to {url}/HOST/PATH when AI_ELN_PAPER_SERVICE is set."""
import gzip
import hashlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

md5 = lambda b: hashlib.md5(b).hexdigest()  # noqa: E731
MATRIX = gzip.compress(b"!Series_title\ttest\n" * 40, mtime=0)
TABLE = gzip.compress(bytes(range(256)) * 3000, mtime=0)
LIST = b"File\tsize\r\nGSM900001_a.txt.gz\t10\r\n"
READS = [gzip.compress(b"@r1\nACGT\n+\nIIII\n" * n, mtime=0) for n in (10, 20, 30)]
PEAKS = gzip.compress(b"chr1\t1\t100\n", mtime=0)
MZTAB = gzip.compress(b"MTD\tmzTab-version\t1.0\n", mtime=0)
CIF = b"data_9TST\n#\n" * 100
GEO = "ftp.ncbi.nlm.nih.gov/geo/series/GSE900nnn/GSE900001/"

SERIES = """^SERIES = GSE900001
!Series_title = Test of H2A | methylation
!Series_status = Public on Jul 05 2016
!Series_pubmed_id = 11111111
!Series_sample_organism = Homo sapiens
!Series_relation = BioProject: https://www.ncbi.nlm.nih.gov/bioproject/PRJNA900001
!Series_relation = SRA: https://www.ncbi.nlm.nih.gov/sra?term=SRP900001
"""
SAMPLE = """^SAMPLE = GSM900001
!Sample_title = K562, rep 1
!Sample_status = Public on Jul 05 2016
!Sample_organism_ch1 = Homo sapiens
!Sample_supplementary_file = ftp://ftp.ncbi.nlm.nih.gov/geo/samples/GSM900nnn/GSM900001/suppl/GSM900001%5Fa.txt.gz
"""


def listing(*names):
    return ("<pre><a href=\"/geo/series/\">Parent Directory</a>\n" + "".join(f'<a href="{n}">{n}</a> 2016-07-05\n' for n in names) + "</pre>").encode()


def run(acc, sample, reads, **more):
    paths = [f"ftp.sra.ebi.ac.uk/vol1/fastq/{acc}/{acc}{'_%d' % (i + 1) if len(reads) > 1 else ''}.fastq.gz" for i in range(len(reads))]
    return {"run_accession": acc, "study_accession": "PRJNA900001", "study_title": "Reads of a test", "scientific_name": "Homo sapiens", "sample_title": sample, "library_strategy": "ChIP-Seq",
            "first_public": "2016-07-05", "fastq_ftp": ";".join(paths), "fastq_bytes": ";".join(str(len(r)) for r in reads), "fastq_md5": ";".join(md5(r) for r in reads),
            "submitted_ftp": "", "submitted_bytes": "", "submitted_md5": "", **more}


RUNS = [run("SRR900002", "input", [READS[2]]), run("SRR900001", "H2A | me", READS[:2])]
#: a run whose file is not what its checksum says
BROKEN = [run("ERR900009", "x", [READS[0]], fastq_md5="0" * 32)]

FILES = {
    GEO + "matrix/": listing("GSE900001_series_matrix.txt.gz"), GEO + "suppl/": listing("GSE900001_counts.txt.gz", "filelist.txt"),
    GEO + "matrix/GSE900001_series_matrix.txt.gz": MATRIX, GEO + "suppl/GSE900001_counts.txt.gz": TABLE, GEO + "suppl/filelist.txt": LIST,
    "ftp.ncbi.nlm.nih.gov/geo/samples/GSM900nnn/GSM900001/suppl/GSM900001%5Fa.txt.gz": TABLE,
    "ftp.sra.ebi.ac.uk/vol1/fastq/SRR900001/SRR900001_1.fastq.gz": READS[0], "ftp.sra.ebi.ac.uk/vol1/fastq/SRR900001/SRR900001_2.fastq.gz": READS[1],
    "ftp.sra.ebi.ac.uk/vol1/fastq/SRR900002/SRR900002.fastq.gz": READS[2], "ftp.sra.ebi.ac.uk/vol1/fastq/ERR900009/ERR900009.fastq.gz": READS[0],
    "www.encodeproject.org/files/ENCFF001AAA/@@download/ENCFF001AAA.bed.gz": PEAKS,
    "ftp.pride.ebi.ac.uk/pride/data/archive/2020/01/PXD900001/result.mztab.gz": MZTAB,
    "files.rcsb.org/download/9TST.cif": CIF,
    "www.ebi.ac.uk/pride/ws/archive/v3/projects/PXD900001": json.dumps({"accession": "PXD900001", "title": "Test peptides", "organisms": [{"name": "Mus musculus"}], "publicationDate": "2020-01-02",
                                                                         "references": [{"pubmedID": 22222222}]}).encode(),
    # PRIDE states a size that is not that of the file
    "www.ebi.ac.uk/pride/ws/archive/v3/projects/PXD900001/files/all": json.dumps([{"fileName": "result.mztab.gz", "fileSizeBytes": 999999, "fileCategory": {"value": "RESULT"}, "publicFileLocations": [
        {"value": "prd_ascp@fasp.ebi.ac.uk:pride/x"}, {"value": "ftp://ftp.pride.ebi.ac.uk/pride/data/archive/2020/01/PXD900001/result.mztab.gz"}]}]).encode(),
    "www.encodeproject.org/ENCSR001AAA/": json.dumps({"accession": "ENCSR001AAA", "@id": "/experiments/ENCSR001AAA/", "description": "H3K27ac ChIP-seq on K562", "date_released": "2015-02-03", "status": "released"}).encode(),
    "www.encodeproject.org/search/": json.dumps({"@graph": [{"accession": "ENCFF001AAA", "href": "/files/ENCFF001AAA/@@download/ENCFF001AAA.bed.gz", "file_size": len(PEAKS), "md5sum": md5(PEAKS), "output_type": "peaks", "assembly": "GRCh38",
                                                             "biological_replicates": [1, 2]}]}).encode(),
    "data.rcsb.org/rest/v1/core/entry/9TST": json.dumps({"struct": {"title": "A TEST STRUCTURE"}, "rcsb_accession_info": {"initial_release_date": "2001-02-03T00:00:00Z"}, "rcsb_entry_info": {"resolution_combined": [1.5]}}).encode(),
}


class Archive:
    """`with Archive() as a:` a.url is the address, a.asked every (method, path) it got; a.cut sends only that many bytes of a supplementary file."""

    def __enter__(self):
        asked = self.asked = []
        service = self
        self.cut = None

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def answer(self, body):
                url = urlparse(self.path)
                q = parse_qs(url.query)
                key = url.path[1:]
                asked.append((self.command, self.path))
                code, data = 404, b"{}"
                if key == "www.ncbi.nlm.nih.gov/geo/query/acc.cgi":
                    code, data = 200, {"GSE900001": SERIES, "GSM900001": SAMPLE}.get(q["acc"][0], "<html>Could not find a public or private accession</html>").encode()
                elif key == "www.ebi.ac.uk/ena/portal/api/filereport":
                    acc = q["accession"][0]
                    code, data = 200, json.dumps(RUNS if acc in ("PRJNA900001", "SRP900001") else BROKEN if acc == "ERR900009" else [r for r in RUNS if r["run_accession"] == acc]).encode()
                elif key.startswith("www.encodeproject.org/ENCSR999"):
                    code = 405
                elif key in FILES:
                    code, data = 200, FILES[key]
                self.send_response(code)
                if code == 405:
                    self.send_header("x-amzn-waf-action", "captcha")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                if body:
                    self.wfile.write(data[:service.cut] if service.cut and "/suppl/" in key and key.endswith(".gz") else data)

            def do_GET(self):
                self.answer(True)

            def do_HEAD(self):
                self.answer(False)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        return self

    def __exit__(self, *a):
        self.server.shutdown()
        self.server.server_close()
