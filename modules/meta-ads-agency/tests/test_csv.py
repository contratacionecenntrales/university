import unittest

from common import ROOT  # configura sys.path

__all__ = ["ROOT"]
from meta_ads.csv_import import load_rows_any, parse_number, read_csv_text
from meta_ads.metrics import normalize

ES_CSV = """﻿Nombre de la campaña;Nombre del conjunto de anuncios;Nombre del anuncio;Entrega del anuncio;Importe gastado (EUR);Impresiones;Alcance;Frecuencia;Clics en el enlace;Compras;Valor de conversión de compras;Coste por compra;Reproducciones de vídeo de 3 segundos;ThruPlays;Inicio del informe;Fin del informe
SALES_TEST;TEST_A;AD_1;activo;1.234,56;123.456;50.000;2,47;1.500;40;2.400,00;30,86;30.000;5.000;2026-11-01;2026-11-07
SALES_TEST;TEST_A;AD_2;inactivo;10,5;900;800;1,13;5;0;0;;;;2026-11-01;2026-11-07
Resultados de 2 anuncios;;;;1.245,06;124.356;;;;40;;;;;2026-11-01;2026-11-07
"""

EN_CSV = """Campaign name,Ad set name,Ad name,Ad delivery,Amount spent (USD),Impressions,Reach,Link clicks,Leads,Cost per lead,Reporting starts,Reporting ends
"LEADS_ES",SET1,AD_A,active,"1,250.75","45,000","20,000",600,50,25.02,2026-11-01,2026-11-07
"""


class CsvTests(unittest.TestCase):
    def test_spanish_export(self):
        rows = read_csv_text(ES_CSV)
        self.assertEqual(len(rows), 2)  # la fila de totales se descarta
        r = rows[0]
        self.assertAlmostEqual(r["spend"], 1234.56)
        self.assertEqual(r["impressions"], 123456)
        self.assertEqual(r["conversions"], 40)           # "Compras", no "Coste por compra"
        self.assertAlmostEqual(r["conversion_value"], 2400)
        self.assertEqual(r["video_3s"], 30000)
        self.assertEqual(r["effective_status"], "ACTIVE")
        self.assertEqual(rows[1]["effective_status"], "PAUSED")
        n = normalize(r)
        self.assertEqual(n.level, "ad")
        self.assertAlmostEqual(n.cpa, 1234.56 / 40)
        self.assertAlmostEqual(n.hook_rate, 30000 / 123456 * 100)
        self.assertEqual(n.date_stop, "2026-11-07")

    def test_english_leads_export(self):
        rows = read_csv_text(EN_CSV, "lead")
        self.assertAlmostEqual(rows[0]["spend"], 1250.75)
        self.assertEqual(rows[0]["impressions"], 45000)
        self.assertEqual(rows[0]["conversions"], 50)

    def test_parse_number_variants(self):
        cases = {"1.234,56": 1234.56, "1,234.56": 1234.56, "1234,5": 1234.5, "1234.5": 1234.5, "€ 12,00": 12.0,
                 "1.234.567": 1234567, "1,234,567": 1234567, "": 0.0, "-": 0.0, "12%": 12.0}
        for s, v in cases.items():
            dec = "," if s in ("1234,5", "€ 12,00") else "."
            self.assertAlmostEqual(parse_number(s, dec), v, msg=s)

    def test_load_rows_any_json_and_errors(self):
        self.assertEqual(load_rows_any('{"data": [{"ad_id": "1"}]}'), [{"ad_id": "1"}])
        self.assertEqual(load_rows_any('[{"ad_id": "1"}]'), [{"ad_id": "1"}])
        for bad in ("", "[1,2]", "{not json", "a,b\n1,2\n"):
            with self.assertRaises(ValueError, msg=bad):
                load_rows_any(bad)


if __name__ == "__main__":
    unittest.main()
