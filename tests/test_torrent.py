"""torrent.py 核心算法单元测试。

运行方式（在仓库根目录）：
    python -m unittest discover -s tests -v
"""

import hashlib
import math
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ed2k  # noqa: E402
import torrent  # noqa: E402


class BencodeTest(unittest.TestCase):
    def test_encode_scalars_and_containers(self):
        self.assertEqual(torrent.bencode(b"spam"), b"4:spam")
        self.assertEqual(torrent.bencode("中文"), b"6:\xe4\xb8\xad\xe6\x96\x87")
        self.assertEqual(torrent.bencode(42), b"i42e")
        self.assertEqual(torrent.bencode(True), b"i1e")
        self.assertEqual(torrent.bencode(["spam", 42]), b"l4:spami42ee")
        self.assertEqual(torrent.bencode({}), b"de")

    def test_encode_sorts_dict_keys(self):
        self.assertEqual(torrent.bencode({"b": 2, "a": 1}), b"d1:ai1e1:bi2ee")
        self.assertEqual(
            torrent.bencode({"nested": {"x": True}}),
            b"d6:nestedd1:xi1eee",
        )

    def test_decode_roundtrip(self):
        value = {"a": [1, 2, {"b": b"x"}], "c": 3}
        decoded, span = torrent.bdecode(torrent.bencode(value))
        self.assertIsNone(span)
        self.assertEqual(decoded, {b"a": [1, 2, {b"b": b"x"}], b"c": 3})

    def test_decode_rejects_malformed_input(self):
        for data in (b"", b"i12", b"4:sp", b"x", b"d1:a", b"l1:a"):
            with self.subTest(data=data):
                with self.assertRaises(torrent.TorrentError):
                    torrent.bdecode(data)

    def test_info_span_points_to_info_dict(self):
        info = {
            b"name": b"demo",
            b"piece length": 16384,
            b"pieces": b"\x00" * 20,
            b"length": 10,
        }
        meta = {b"announce": b"http://tracker/announce", b"info": info}
        data = torrent.bencode(meta)
        decoded, span = torrent.bdecode(data)
        self.assertEqual(decoded[b"info"], info)
        self.assertIsNotNone(span)
        self.assertEqual(data[span[0]:span[1]], torrent.bencode(info))
        self.assertEqual(
            hashlib.sha1(data[span[0]:span[1]]).hexdigest(),
            hashlib.sha1(torrent.bencode(info)).hexdigest(),
        )


class PieceSizeTest(unittest.TestCase):
    def test_supported_piece_size(self):
        self.assertEqual(torrent.supported_piece_size(16384), 16384)
        self.assertEqual(torrent.supported_piece_size("32768"), 32768)
        self.assertEqual(torrent.supported_piece_size(134217728), 134217728)
        for invalid in (0, 1, 16383, 24576, 268435456, 1073741824, 2147483648, -16384, "abc", None):
            with self.subTest(value=invalid):
                self.assertEqual(torrent.supported_piece_size(invalid), 0)

    def test_auto_piece_size(self):
        self.assertEqual(torrent.auto_piece_size(1), 16384)
        self.assertEqual(torrent.auto_piece_size(16384 * 2048), 16384)
        self.assertEqual(torrent.auto_piece_size(16384 * 2049), 32768)
        self.assertEqual(torrent.auto_piece_size(2 ** 40), 134217728)
        self.assertEqual(torrent.auto_piece_size(2 ** 50), 134217728)

    def test_normalize_trackers(self):
        raw = "udp://a:80/announce, http://b/announce\nbad-tracker\nudp://a:80/announce"
        self.assertEqual(
            torrent.normalize_trackers(raw),
            ["udp://a:80/announce", "http://b/announce"],
        )
        self.assertEqual(torrent.normalize_trackers(None), [])


class BuildLayoutTest(unittest.TestCase):
    def test_single_file(self):
        records = [{"id": "1", "name": "movie.mkv", "rel_path": "movie.mkv", "size": 100}]
        layout = torrent.build_layout(records, "自定义名称")
        self.assertTrue(layout["single"])
        self.assertEqual(layout["name"], "自定义名称")
        self.assertEqual(layout["files"], [{"id": "1", "path": [], "size": 100}])
        self.assertEqual(layout["total_size"], 100)

    def test_single_file_cleans_slashes_in_hint(self):
        records = [{"id": "1", "name": "a.mkv", "rel_path": "a.mkv", "size": 1}]
        self.assertEqual(torrent.build_layout(records, "目录/名字")["name"], "目录_名字")

    def test_multi_file_strips_common_root(self):
        records = [
            {"id": "1", "name": "ep1.mkv", "rel_path": "Show/ep1.mkv", "size": 10},
            {"id": "2", "name": "ep2.mkv", "rel_path": "Show/sub/ep2.mkv", "size": 20},
        ]
        layout = torrent.build_layout(records)
        self.assertFalse(layout["single"])
        self.assertEqual(layout["name"], "Show")
        self.assertEqual(
            [entry["path"] for entry in layout["files"]],
            [["ep1.mkv"], ["sub", "ep2.mkv"]],
        )
        self.assertEqual(layout["total_size"], 30)

    def test_multi_file_custom_root_keeps_relative_paths(self):
        records = [
            {"id": "1", "name": "ep1.mkv", "rel_path": "Show/ep1.mkv", "size": 10},
            {"id": "2", "name": "ep2.mkv", "rel_path": "Show/ep2.mkv", "size": 20},
        ]
        layout = torrent.build_layout(records, "合集")
        self.assertEqual(layout["name"], "合集")
        self.assertEqual(
            [entry["path"] for entry in layout["files"]],
            [["ep1.mkv"], ["ep2.mkv"]],
        )

    def test_duplicate_paths_get_suffix(self):
        records = [
            {"id": "1", "name": "x.mkv", "rel_path": "x.mkv", "size": 10},
            {"id": "2", "name": "x.mkv", "rel_path": "x.mkv", "size": 20},
        ]
        layout = torrent.build_layout(records)
        self.assertEqual(
            [entry["path"] for entry in layout["files"]],
            [["x.mkv"], ["x (2).mkv"]],
        )

    def test_unique_components_adds_suffix_for_duplicates(self):
        used = set()
        self.assertEqual(
            torrent._unique_components(["dir", "x.mkv"], used),
            ["dir", "x.mkv"],
        )
        self.assertEqual(
            torrent._unique_components(["dir", "x.mkv"], used),
            ["dir", "x (2).mkv"],
        )


class TorrentCreateTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = self._tmp.name
        self.blob_dir = os.path.join(self.root, "blobs")

    def tearDown(self):
        self._tmp.cleanup()

    def write_source(self, rel_path, data):
        path = os.path.join(self.root, "src", *rel_path.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as fh:
            fh.write(data)
        return path

    def make_records(self, specs):
        records = []
        for index, (rel_path, data) in enumerate(specs):
            path = self.write_source(rel_path, data)
            records.append({
                "id": "id%02d" % index,
                "name": os.path.basename(rel_path),
                "rel_path": rel_path,
                "path": path,
                "size": len(data),
            })
        return records

    def create(self, records, **options):
        out_path = os.path.join(self.root, "out", "result.torrent")
        result = torrent.create_torrent(records, self.blob_dir, out_path, **options)
        with open(out_path, "rb") as fh:
            data = fh.read()
        return result, data, out_path

    def test_single_file_torrent(self):
        records = self.make_records([("movie.mkv", b"hello world")])
        result, data, out_path = self.create(records)

        self.assertTrue(result["single_file"])
        self.assertEqual(result["file_name"], "movie.mkv.torrent")
        self.assertEqual(result["total_size"], 11)
        self.assertEqual(result["file_count"], 1)
        self.assertEqual(result["piece_length"], 16384)
        self.assertEqual(result["piece_count"], 1)
        self.assertEqual(os.path.getsize(out_path), result["size"])

        parsed = torrent.parse_torrent(data)
        self.assertEqual(parsed["info_hash"], result["info_hash"])
        self.assertEqual(parsed["name"], "movie.mkv")
        self.assertEqual(parsed["total_size"], 11)
        self.assertEqual(parsed["files"], [{"path": "movie.mkv", "size": 11}])
        self.assertEqual(parsed["piece_count"], 1)

    def test_explicit_max_piece_size(self):
        records = self.make_records([("big.bin", b"x" * 50000)])
        result, data, _ = self.create(records, piece_size=134217728)
        self.assertEqual(result["piece_length"], 134217728)
        self.assertEqual(result["piece_count"], 1)
        parsed = torrent.parse_torrent(data)
        self.assertEqual(parsed["piece_count"], 1)
        self.assertEqual(parsed["info_hash"], result["info_hash"])

    def test_oversized_piece_size_falls_back_to_auto(self):
        records = self.make_records([("big.bin", b"x" * 50000)])
        result, _, _ = self.create(records, piece_size=1073741824)
        self.assertEqual(result["piece_length"], torrent.auto_piece_size(50000))

    def test_multi_file_torrent_layout_and_hash(self):
        data1 = b"A" * 20000
        data2 = b"B" * 30000
        records = self.make_records([("Show/ep1.mkv", data1), ("Show/sub/ep2.mkv", data2)])
        result, data, _ = self.create(records)

        self.assertFalse(result["single_file"])
        self.assertEqual(result["name"], "Show")
        self.assertEqual(result["total_size"], 50000)
        self.assertEqual(result["file_count"], 2)
        self.assertEqual(result["piece_count"], math.ceil(50000 / 16384))
        self.assertEqual(
            [entry["path"] for entry in result["files"]],
            ["ep1.mkv", "sub/ep2.mkv"],
        )

        parsed = torrent.parse_torrent(data)
        self.assertEqual(parsed["info_hash"], result["info_hash"])
        self.assertEqual(
            [(entry["path"], entry["size"]) for entry in parsed["files"]],
            [("ep1.mkv", 20000), ("sub/ep2.mkv", 30000)],
        )

        meta, span = torrent.bdecode(data)
        self.assertIsNotNone(span)
        info_files = meta[b"info"][b"files"]
        self.assertEqual(
            [entry[b"path"] for entry in info_files],
            [[b"ep1.mkv"], [b"sub", b"ep2.mkv"]],
        )

    def test_trackers_private_comment_and_embedded_links(self):
        records = self.make_records([("a.mkv", b"abc")])
        link = ed2k.make_ed2k_link("a.mkv", 3, "a448017aaf21d8525fc10ae87aa6729d")
        result, data, _ = self.create(
            records,
            trackers=["http://t1/announce", "udp://t2:80/announce", "bad"],
            private=True,
            comment="hello",
            embedded_links=[link, "not-a-link", link],
        )

        self.assertEqual(
            result["trackers"],
            ["http://t1/announce", "udp://t2:80/announce"],
        )
        self.assertTrue(result["private"])
        self.assertEqual(result["embedded_count"], 1)

        parsed = torrent.parse_torrent(data)
        self.assertTrue(parsed["private"])
        self.assertEqual(parsed["comment"], "hello")
        self.assertEqual(parsed["trackers"], result["trackers"])

        meta, _ = torrent.bdecode(data)
        self.assertEqual(meta[b"announce"], b"http://t1/announce")
        self.assertEqual(
            meta[b"announce-list"],
            [[b"http://t1/announce"], [b"udp://t2:80/announce"]],
        )
        self.assertEqual(meta[b"ed2k-links"], link.encode("utf-8"))

    def test_estimate_matches_created_file(self):
        records = self.make_records([("a.bin", b"x" * 20000), ("b.bin", b"y" * 30000)])
        options = {
            "trackers": ["udp://tracker:80/announce"],
            "piece_size": 32768,
            "private": True,
            "comment": "estimate",
        }
        estimate = torrent.estimate_torrent(records, **options)
        result, _, _ = self.create(records, **options)

        self.assertEqual(estimate["size"], result["size"])
        self.assertEqual(estimate["piece_length"], result["piece_length"])
        self.assertEqual(estimate["piece_count"], result["piece_count"])
        self.assertEqual(estimate["total_size"], result["total_size"])
        self.assertEqual(estimate["file_count"], result["file_count"])

    def test_progress_callback_finishes_at_total(self):
        records = self.make_records([("a.bin", b"z" * 40000)])
        calls = []
        self.create(records, progress=lambda done, total: calls.append((done, total)))
        self.assertEqual(calls[-1], (40000, 40000))
        self.assertTrue(all(total == 40000 for _, total in calls))

    def test_rejects_empty_records(self):
        with self.assertRaises(torrent.TorrentError):
            torrent.create_torrent([], self.blob_dir, os.path.join(self.root, "x.torrent"))

    def test_rejects_missing_source_file(self):
        records = [{
            "id": "1",
            "name": "missing.bin",
            "rel_path": "missing.bin",
            "path": os.path.join(self.root, "nope.bin"),
            "size": 10,
        }]
        with self.assertRaises(torrent.TorrentError):
            self.create(records)

    def test_rejects_size_mismatch(self):
        records = self.make_records([("a.bin", b"12345")])
        records[0]["size"] = 10
        with self.assertRaises(torrent.TorrentError):
            self.create(records)


class TorrentParseTest(unittest.TestCase):
    def test_rejects_non_torrent(self):
        for data in (b"not a torrent", b"d4:infoi1ee", torrent.bencode({b"announce": b"http://x"})):
            with self.subTest(data=data):
                with self.assertRaises(torrent.TorrentError):
                    torrent.parse_torrent(data)

    def test_rejects_missing_piece_fields(self):
        meta = {
            "info": {
                "name": b"x",
                "piece length": 16384,
                "length": 10,
            }
        }
        with self.assertRaises(torrent.TorrentError):
            torrent.parse_torrent(torrent.bencode(meta))

    def test_rejects_zero_piece_length(self):
        meta = {
            "info": {
                "name": b"x",
                "piece length": 0,
                "pieces": b"\x00" * 20,
                "length": 10,
            }
        }
        with self.assertRaises(torrent.TorrentError):
            torrent.parse_torrent(torrent.bencode(meta))


class TorrentEditTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = self._tmp.name
        self.blob_dir = os.path.join(self.root, "blobs")
        self.result, self.data = self.build()

    def tearDown(self):
        self._tmp.cleanup()

    def write_source(self, rel_path, data):
        path = os.path.join(self.root, "src", *rel_path.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as fh:
            fh.write(data)
        return path

    def build(self):
        specs = [("Show/ep1.mkv", b"A" * 20000), ("Show/sub/ep2.mkv", b"B" * 30000)]
        records = []
        for index, (rel_path, payload) in enumerate(specs):
            records.append({
                "id": "id%d" % index,
                "name": os.path.basename(rel_path),
                "rel_path": rel_path,
                "path": self.write_source(rel_path, payload),
                "size": len(payload),
            })
        out_path = os.path.join(self.root, "base.torrent")
        result = torrent.create_torrent(
            records, self.blob_dir, out_path,
            trackers=["udp://origin:80/announce"], comment="original",
        )
        with open(out_path, "rb") as fh:
            return result, fh.read()

    def test_comment_change_keeps_info_hash(self):
        before = torrent.parse_torrent(self.data)
        edited = torrent.edit_torrent(self.data, {"batch": False, "comment": "新注释"})
        after = torrent.parse_torrent(edited)
        self.assertEqual(after["info_hash"], before["info_hash"])
        self.assertEqual(after["comment"], "新注释")

    def test_edit_embedded_ed2k_links(self):
        link = "ed2k://|file|a.mkv|3|0123456789ABCDEF0123456789ABCDEF|/"
        edited = torrent.edit_torrent(self.data, {
            "batch": False,
            "embedded_links": [link],
        })
        self.assertIn(b"ed2k-links", edited)
        self.assertIn(link.encode(), edited)
        before = torrent.parse_torrent(self.data)
        after = torrent.parse_torrent(edited)
        self.assertEqual(after["info_hash"], before["info_hash"])
        cleared = torrent.edit_torrent(edited, {"batch": False, "embedded_links": []})
        self.assertNotIn(b"ed2k-links", cleared)

    def test_name_change_updates_info_hash(self):
        before = torrent.parse_torrent(self.data)
        edited = torrent.edit_torrent(self.data, {"batch": False, "name": "改名后的种子"})
        after = torrent.parse_torrent(edited)
        self.assertNotEqual(after["info_hash"], before["info_hash"])
        self.assertEqual(after["name"], "改名后的种子")

    def test_rename_files(self):
        edited = torrent.edit_torrent(self.data, {
            "batch": False,
            "files": ["Show2/renamed1.mkv", "Show2/sub/renamed2.mkv"],
        })
        after = torrent.parse_torrent(edited)
        self.assertEqual(
            [entry["path"] for entry in after["files"]],
            ["Show2/renamed1.mkv", "Show2/sub/renamed2.mkv"],
        )

    def test_file_count_mismatch_raises(self):
        with self.assertRaises(torrent.TorrentError):
            torrent.edit_torrent(self.data, {"batch": False, "files": ["only.mkv"]})

    def test_batch_tracker_edit_keeps_info_hash(self):
        before = torrent.parse_torrent(self.data)
        edited = torrent.edit_torrent(self.data, {
            "batch": True,
            "trackers": ["https://new.tracker/announce"],
        })
        after = torrent.parse_torrent(edited)
        self.assertEqual(after["info_hash"], before["info_hash"])
        self.assertEqual(after["name"], before["name"])
        self.assertEqual(after["trackers"], ["https://new.tracker/announce"])

    def test_clearing_trackers_removes_announce(self):
        edited = torrent.edit_torrent(self.data, {"batch": True, "trackers": []})
        meta, _ = torrent.bdecode(edited)
        self.assertNotIn(b"announce", meta)
        self.assertNotIn(b"announce-list", meta)
        self.assertEqual(torrent.parse_torrent(edited)["trackers"], [])

    def test_private_toggle(self):
        before = torrent.parse_torrent(self.data)
        edited = torrent.edit_torrent(self.data, {"batch": False, "private": True})
        after = torrent.parse_torrent(edited)
        self.assertTrue(after["private"])
        self.assertNotEqual(after["info_hash"], before["info_hash"])

        cleared = torrent.edit_torrent(edited, {"batch": False, "private": False})
        self.assertFalse(torrent.parse_torrent(cleared)["private"])

    def test_source_field(self):
        edited = torrent.edit_torrent(self.data, {"batch": False, "source": "PTER"})
        self.assertEqual(torrent.parse_torrent(edited)["source"], "PTER")

    def test_tree_roundtrip_preserves_info_hash(self):
        before = torrent.parse_torrent(self.data)
        tree = torrent.parse_torrent_tree(self.data)["tree"]
        edited = torrent.edit_torrent(self.data, {"tree": tree})
        after = torrent.parse_torrent(edited)
        self.assertEqual(after["info_hash"], before["info_hash"])
        self.assertEqual(edited, self.data)

    def test_tree_roundtrip_is_byte_identical(self):
        meta, _ = torrent.bdecode(self.data)
        rebuilt = torrent.tree_to_bencode(torrent.to_tree(meta))
        self.assertEqual(rebuilt, meta)

    def test_invalid_tree_b64_raises(self):
        with self.assertRaises(torrent.TorrentError):
            torrent.tree_to_bencode({"$b64": "!!!"})

    def test_parse_tree_rejects_invalid_torrent(self):
        with self.assertRaises(torrent.TorrentError):
            torrent.parse_torrent_tree(b"garbage")


if __name__ == "__main__":
    unittest.main()
