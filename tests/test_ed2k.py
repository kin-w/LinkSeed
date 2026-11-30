"""ed2k.py 核心算法单元测试。

运行方式（在仓库根目录）：
    python -m unittest discover -s tests -v
"""

import os
import random
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ed2k  # noqa: E402

try:
    from Crypto.Hash import MD4 as CryptoMD4
except Exception:  # pragma: no cover - 仅在未安装 pycryptodome 时触发
    CryptoMD4 = None

NEED_CRYPTO = unittest.skipIf(CryptoMD4 is None, "需要 pycryptodome 作为独立参考实现")


def crypto_md4(data):
    digest = CryptoMD4.new()
    digest.update(data)
    return digest.digest()


def reference_ed2k(path):
    """用 pycryptodome 独立实现的 ED2K 参考算法。"""
    size = os.path.getsize(path)
    if size <= ed2k.PART_SIZE:
        digest = CryptoMD4.new()
        with open(path, "rb") as fh:
            while True:
                chunk = fh.read(1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
        return digest.hexdigest().upper(), size

    root = CryptoMD4.new()
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(ed2k.PART_SIZE)
            if not chunk:
                break
            part = CryptoMD4.new()
            part.update(chunk)
            root.update(part.digest())
    return root.hexdigest().upper(), size


class MD4VectorTest(unittest.TestCase):
    """RFC 1320 标准测试向量，验证 md4() 后端实现本身正确。"""

    VECTORS = [
        (b"", "31d6cfe0d16ae931b73c59d7e0c089c0"),
        (b"a", "bde52cb31de33e46245e05fbdbd6fb24"),
        (b"abc", "a448017aaf21d8525fc10ae87aa6729d"),
        (b"message digest", "d9130a8164549fe818874806e1c7014b"),
        (b"abcdefghijklmnopqrstuvwxyz", "d79e1c308aa5bbcdeea8ed63df412da9"),
        (
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
            "043f8582f241db351ce627e153e7f0e4",
        ),
        (
            b"1234567890123456789012345678901234567890123456789012345678901234567890"
            b"1234567890",
            "e33b4ddc9c38f2199c3e7b164fcc0536",
        ),
    ]

    def test_rfc1320_vectors(self):
        for message, expected in self.VECTORS:
            with self.subTest(size=len(message)):
                digest = ed2k.md4()
                digest.update(message)
                self.assertEqual(digest.hexdigest(), expected)

    @NEED_CRYPTO
    def test_pure_md4_matches_reference(self):
        rng = random.Random(20241130)
        for size in (0, 1, 3, 55, 56, 63, 64, 65, 127, 128, 255, 1000, 4096):
            data = rng.randbytes(size)
            with self.subTest(size=size):
                one_shot = ed2k._PureMD4()
                one_shot.update(data)
                self.assertEqual(one_shot.digest(), crypto_md4(data))

                chunked = ed2k._PureMD4()
                offset = 0
                while offset < size:
                    step = min(size - offset, rng.randint(1, 17))
                    chunked.update(data[offset:offset + step])
                    offset += step
                self.assertEqual(chunked.digest(), crypto_md4(data))

    @NEED_CRYPTO
    def test_pure_md4_multiblock_input(self):
        rng = random.Random(7)
        data = rng.randbytes(100000)
        digest = ed2k._PureMD4()
        digest.update(data)
        self.assertEqual(digest.digest(), crypto_md4(data))


class Ed2kHashTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = self._tmp.name

    def tearDown(self):
        self._tmp.cleanup()

    def write(self, name, data):
        path = os.path.join(self.dir, name)
        with open(path, "wb") as fh:
            fh.write(data)
        return path

    def test_small_file_uses_known_vector(self):
        path = self.write("abc.bin", b"abc")
        digest, size = ed2k.ed2k_hash(path)
        self.assertEqual(size, 3)
        self.assertEqual(digest, "A448017AAF21D8525FC10AE87AA6729D")

    def test_small_file_progress_reports_final_size(self):
        path = self.write("abc.bin", b"abc")
        calls = []
        ed2k.ed2k_hash(path, lambda done, total: calls.append((done, total)))
        self.assertTrue(calls)
        self.assertEqual(calls[-1], (3, 3))
        self.assertTrue(all(total == 3 for _, total in calls))

    @NEED_CRYPTO
    def test_exact_part_boundary_is_hashed_as_single_part(self):
        path = self.write("exact.bin", b"\0" * ed2k.PART_SIZE)
        expected, size = reference_ed2k(path)
        self.assertEqual(ed2k.ed2k_hash(path), (expected, size))

    @NEED_CRYPTO
    def test_part_boundary_plus_one_uses_root_hash(self):
        data = b"\1" * ed2k.PART_SIZE + b"\2"
        path = self.write("overflow.bin", data)
        expected, size = reference_ed2k(path)
        self.assertEqual(ed2k.ed2k_hash(path), (expected, size))

    @NEED_CRYPTO
    def test_multi_part_file_and_progress(self):
        part = ed2k.PART_SIZE
        data = b"\3" * (2 * part + 5)
        path = self.write("multi.bin", data)
        calls = []
        actual = ed2k.ed2k_hash(path, lambda done, total: calls.append((done, total)))
        expected, size = reference_ed2k(path)

        self.assertEqual(actual, (expected, size))
        self.assertEqual(calls[-1], (size, size))
        self.assertEqual(calls, sorted(calls))
        self.assertTrue(all(total == size for _, total in calls))

    @NEED_CRYPTO
    def test_progress_chunks_follow_part_size(self):
        path = self.write("multi.bin", b"\4" * (2 * ed2k.PART_SIZE + 5))
        calls = []
        ed2k.ed2k_hash(path, lambda done, total: calls.append(done))
        self.assertEqual(
            calls,
            [ed2k.PART_SIZE, 2 * ed2k.PART_SIZE, 2 * ed2k.PART_SIZE + 5],
        )


class Ed2kLinkTest(unittest.TestCase):
    def test_make_link_escapes_and_uppercases(self):
        link = ed2k.make_ed2k_link("a|b%c\nd.mkv", 123, "a448017aaf21d8525fc10ae87aa6729d")
        self.assertEqual(
            link,
            "ed2k://|file|a%7Cb%25c d.mkv|123|A448017AAF21D8525FC10AE87AA6729D|/",
        )

    def test_make_link_coerces_size(self):
        link = ed2k.make_ed2k_link("x", "42", "0" * 32)
        self.assertIn("|42|", link)

    def test_parse_single_link(self):
        link = ed2k.make_ed2k_link("测试 文件.mkv", 1234, "ab" * 16)
        items = ed2k.parse_ed2k_text("前缀 %s 后缀" % link)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["name"], "测试 文件.mkv")
        self.assertEqual(items[0]["size"], 1234)
        self.assertEqual(items[0]["hash"], "AB" * 16)
        self.assertEqual(items[0]["link"], link)

    def test_parse_unquotes_percent_and_replaces_pipe(self):
        text = "ed2k://|file|a%7Cb%20c.mkv|10|" + ("cd" * 16) + "|/"
        items = ed2k.parse_ed2k_text(text)
        self.assertEqual(items[0]["name"], "a_b c.mkv")

    def test_parse_dedupes_identical_entries(self):
        link = ed2k.make_ed2k_link("x.mkv", 10, "ef" * 16)
        items = ed2k.parse_ed2k_text((link + "\n") * 3)
        self.assertEqual(len(items), 1)

    def test_parse_skips_invalid_size_and_long_names(self):
        zero = "ed2k://|file|zero.mkv|0|%s|/" % ("11" * 16)
        long_name = "x" * 256 + ".mkv"
        too_long = ed2k.make_ed2k_link(long_name, 10, "22" * 16)
        good = ed2k.make_ed2k_link("ok.mkv", 10, "33" * 16)
        items = ed2k.parse_ed2k_text("\n".join([zero, too_long, good]))
        self.assertEqual([item["name"] for item in items], ["ok.mkv"])

    def test_parse_respects_limit(self):
        links = "\n".join(
            ed2k.make_ed2k_link("f%d.mkv" % i, 10, "%032x" % i) for i in range(5)
        )
        self.assertEqual(len(ed2k.parse_ed2k_text(links, limit=2)), 2)

    def test_parse_empty_or_invalid_text(self):
        self.assertEqual(ed2k.parse_ed2k_text(""), [])
        self.assertEqual(ed2k.parse_ed2k_text(None), [])
        self.assertEqual(ed2k.parse_ed2k_text("ed2k://|file|broken"), [])


if __name__ == "__main__":
    unittest.main()
