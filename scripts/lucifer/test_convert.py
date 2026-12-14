"""Lucifer 변환 파이프라인 테스트. pytest 없이 표준 unittest 로 돌린다."""
import tempfile
import unittest
from pathlib import Path

import convert
import converters


class TestNeedsConversion(unittest.TestCase):
    def test_missing_target_needs_conversion(self):
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "a.pptx"
            src.write_bytes(b"x")
            dst = Path(d) / "_ai" / "a.pdf"
            self.assertTrue(convert.needs_conversion(src, dst))

    def test_fresh_target_skipped(self):
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "a.pptx"
            src.write_bytes(b"x")
            dst = Path(d) / "a.pdf"
            dst.write_bytes(b"y")  # src 보다 나중에 생성 -> 최신
            self.assertFalse(convert.needs_conversion(src, dst))


class TestPlanTargets(unittest.TestCase):
    def test_maps_pptx_to_pdf_under_ai(self):
        with tempfile.TemporaryDirectory() as d:
            data = Path(d)
            (data / "기획").mkdir()
            src = data / "기획" / "deck.pptx"
            src.write_bytes(b"x")
            pairs = convert.plan_targets(data)
            self.assertEqual(len(pairs), 1)
            got_src, got_dst = pairs[0]
            self.assertEqual(got_src, src)
            # 원본 확장자를 이름에 남긴다 (deck.pdf 가 아니라 deck.pptx.pdf)
            self.assertEqual(got_dst, data / "_ai" / "기획" / "deck.pptx.pdf")

    def test_same_stem_different_suffix_do_not_collide(self):
        # report.docx 와 report.pptx 가 같은 목적지로 가면 두 번째가
        # "이미 최신" 으로 조용히 건너뛰어진다. 목적지가 달라야 한다.
        with tempfile.TemporaryDirectory() as d:
            data = Path(d)
            (data / "report.docx").write_bytes(b"x")
            (data / "report.pptx").write_bytes(b"x")
            targets = {dst for _, dst in convert.plan_targets(data)}
            self.assertEqual(len(targets), 2)

    def test_ignores_files_already_under_ai(self):
        # _ai/ 안의 pptx 를 쓴다. pdf 로 하면 "변환 대상 아님" 때문에
        # 걸러져서 _ai 제외 로직을 실제로 검증하지 못한다.
        with tempfile.TemporaryDirectory() as d:
            data = Path(d)
            (data / "_ai").mkdir()
            (data / "_ai" / "stale.pptx").write_bytes(b"x")
            self.assertEqual(convert.plan_targets(data), [])

    def test_pdf_needs_no_conversion(self):
        with tempfile.TemporaryDirectory() as d:
            data = Path(d)
            (data / "already.pdf").write_bytes(b"x")
            self.assertEqual(convert.plan_targets(data), [])


class TestConvertDocument(unittest.TestCase):
    def test_converts_txt_to_requested_path(self):
        # soffice 는 <stem>.pdf 로 만들지만, 우리가 요청한 이름으로 와야 한다.
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "hello.txt"
            src.write_text("Lucifer\n", encoding="utf-8")
            dst = Path(d) / "_ai" / "hello.txt.pdf"
            result = converters.convert_document(src, dst)
            self.assertEqual(result, dst)
            self.assertTrue(dst.exists())
            self.assertGreater(dst.stat().st_size, 0)
            # 원본은 그대로 남아야 한다
            self.assertTrue(src.exists())


class TestVideoTargets(unittest.TestCase):
    def test_maps_mp4_to_markdown_under_ai(self):
        with tempfile.TemporaryDirectory() as d:
            data = Path(d)
            src = data / "demo.mp4"
            src.write_bytes(b"x")
            pairs = convert.plan_targets(data)
            self.assertEqual(len(pairs), 1)
            self.assertEqual(pairs[0][1], data / "_ai" / "demo.mp4.md")

    def test_frame_cap_is_twenty(self):
        self.assertEqual(converters.MAX_FRAMES, 20)


class TestVideoFrameHygiene(unittest.TestCase):
    """ffmpeg 가 필요하므로 서버에서만 통과한다."""

    def test_stale_frames_from_previous_run_are_cleared(self):
        import subprocess

        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            src = root / "clip.mp4"
            # 단일 연속 testsrc 는 프레임 간 변화가 너무 미세해 scene 점수가
            # 0.3 문턱을 절대 넘지 않는다 (실측 최댓값 ~0.02) -> ffmpeg 가 프레임을
            # 하나도 못 뽑아 convert_video 가 위생 검사 이전에 RuntimeError 로
            # 죽는다. Step 6 스모크 테스트와 같은 방식으로 뚜렷한 장면 전환을
            # 하나 만들어 실제로 프레임이 뽑히도록 한다.
            subprocess.run(
                ["ffmpeg", "-nostdin", "-y",
                 "-f", "lavfi", "-i", "testsrc=duration=1:size=160x120:rate=5",
                 "-f", "lavfi", "-i", "color=c=blue:duration=1:size=160x120:rate=5",
                 "-filter_complex", "[0:v][1:v]concat=n=2:v=1", str(src)],
                capture_output=True, timeout=120,
            )
            self.assertTrue(src.exists(), "테스트 영상 생성 실패")

            dst = root / "_ai" / "clip.mp4.md"
            frames_dir = dst.parent / "clip.mp4.frames"
            frames_dir.mkdir(parents=True)
            # 지난 실행이 남긴 것처럼 높은 번호의 프레임을 심어둔다.
            stale = frames_dir / "frame_099.jpg"
            stale.write_bytes(b"stale")

            # Ollama 호출은 느리고 네트워크에 의존하므로 대체한다.
            original = converters._describe_image
            converters._describe_image = lambda p: "테스트 설명"
            try:
                converters.convert_video(src, dst)
            finally:
                converters._describe_image = original

            self.assertFalse(
                stale.exists(),
                "이전 실행의 프레임이 남아 새 문서에 섞인다",
            )
            self.assertNotIn("frame_099", dst.read_text(encoding="utf-8"))


class TestFailureIsolation(unittest.TestCase):
    def test_convert_one_rejects_unknown_suffix(self):
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "mystery.xyz"
            src.write_bytes(b"x")
            with self.assertRaises(RuntimeError):
                convert.convert_one(src, Path(d) / "_ai" / "mystery.xyz.pdf")

    def test_one_failing_file_does_not_stop_the_others(self):
        """한 파일이 터져도 나머지는 계속 변환돼야 한다."""
        original = converters.convert_document
        attempted = []

        def flaky(src: Path, dst: Path) -> Path:
            attempted.append(src.name)
            if src.name == "bad.txt":
                raise RuntimeError("의도된 실패")
            return original(src, dst)

        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            data = root / "Proj" / "data"
            data.mkdir(parents=True)
            (root / "_common").mkdir()
            for name in ("aaa.txt", "bad.txt", "zzz.txt"):
                (data / name).write_text("x\n", encoding="utf-8")

            converters.convert_document = flaky
            original_error_log = convert.ERROR_LOG
            convert.ERROR_LOG = root / "_common" / "_convert-errors.log"
            try:
                converted = convert.run_once(root)
            finally:
                converters.convert_document = original
                convert.ERROR_LOG = original_error_log

        # bad.txt 가 터졌지만 앞뒤 파일은 모두 시도·성공했어야 한다
        self.assertEqual(attempted, ["aaa.txt", "bad.txt", "zzz.txt"])
        self.assertEqual(converted, 2)

    def test_missing_root_returns_zero_without_raising(self):
        self.assertEqual(convert.run_once(Path("/nonexistent-lucifer-xyz")), 0)


class TestYoutubeLinks(unittest.TestCase):
    def test_extracts_video_ids(self):
        text = (
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ\n"
            "메모 한 줄\n"
            "https://youtu.be/abc12345678\n"
        )
        self.assertEqual(
            converters.extract_youtube_ids(text),
            ["dQw4w9WgXcQ", "abc12345678"],
        )

    def test_ignores_non_youtube_urls(self):
        self.assertEqual(converters.extract_youtube_ids("https://example.com/x"), [])

    def test_links_md_is_a_conversion_target(self):
        with tempfile.TemporaryDirectory() as d:
            data = Path(d)
            (data / "links.md").write_text("https://youtu.be/abc12345678\n", encoding="utf-8")
            pairs = convert.plan_targets(data)
            self.assertEqual(len(pairs), 1)
            self.assertEqual(pairs[0][1], data / "_ai" / "links" / ".done")

    def test_prefers_korean_when_both_languages_exist(self):
        # sorted() 에 맡기면 'en' < 'ko' 라 영어가 항상 이긴다.
        from unittest import mock

        with tempfile.TemporaryDirectory() as d:
            data = Path(d)
            src = data / "links.md"
            src.write_text("https://youtu.be/abc12345678\n", encoding="utf-8")
            dst = data / "_ai" / "links" / ".done"
            dst.parent.mkdir(parents=True)

            class FakeResult:
                returncode = 0

            def fake_run(cmd, **kwargs):
                # yt-dlp 가 두 언어를 모두 받아온 상황
                (dst.parent / "abc12345678.en.srt").write_text("english body", encoding="utf-8")
                (dst.parent / "abc12345678.ko.srt").write_text("한국어 본문", encoding="utf-8")
                return FakeResult()

            with mock.patch.object(converters.subprocess, "run", fake_run):
                converters.convert_youtube_links(src, dst)

            body = (dst.parent / "abc12345678.md").read_text(encoding="utf-8")
            self.assertIn("자막 언어: ko", body)
            self.assertIn("한국어 본문", body)
            self.assertNotIn("english body", body)

    def test_done_marker_is_not_written_when_a_video_fails(self):
        # 마커를 쓰면 needs_conversion 이 이후 실행을 전부 건너뛰어
        # 나중에 자동 자막이 생겨도 영원히 재시도되지 않는다.
        from unittest import mock

        with tempfile.TemporaryDirectory() as d:
            data = Path(d)
            src = data / "links.md"
            src.write_text("https://youtu.be/abc12345678\n", encoding="utf-8")
            dst = data / "_ai" / "links" / ".done"
            dst.parent.mkdir(parents=True)

            class FakeResult:
                returncode = 1

            with mock.patch.object(converters.subprocess, "run", lambda *a, **k: FakeResult()):
                with self.assertRaises(RuntimeError):
                    converters.convert_youtube_links(src, dst)

            self.assertFalse(dst.exists(), "실패했는데 완료 표식이 생겼다")
            self.assertTrue((dst.parent / "abc12345678.failed").exists())

    def test_backoff_skip_does_not_look_like_completion(self):
        """두 번째 실행에서 백오프로 건너뛰어도 완료 표식이 생기면 안 된다.

        failures 만 보고 판단하면 두 번째 실행에서 목록이 비어 .done 이 써지고,
        needs_conversion 이 이후를 전부 막아 24시간 재시도가 영원히 안 온다.
        """
        from unittest import mock

        with tempfile.TemporaryDirectory() as d:
            data = Path(d)
            src = data / "links.md"
            src.write_text("https://youtu.be/abc12345678\n", encoding="utf-8")
            dst = data / "_ai" / "links" / ".done"
            dst.parent.mkdir(parents=True)

            class FakeResult:
                returncode = 1

            calls = []

            def fake_run(*a, **k):
                calls.append(1)
                return FakeResult()

            with mock.patch.object(converters.subprocess, "run", fake_run):
                # 1회차: 실제 시도 -> 실패 -> 예외
                with self.assertRaises(RuntimeError):
                    converters.convert_youtube_links(src, dst)
                # 2회차: 백오프 구간이라 yt-dlp 를 부르지 않고 조용히 통과
                converters.convert_youtube_links(src, dst)

            self.assertEqual(len(calls), 1, "백오프 중인데 yt-dlp 를 다시 불렀다")
            self.assertFalse(
                dst.exists(),
                "자막을 못 받았는데 완료 표식이 생겼다 (이후 재시도가 영원히 막힌다)",
            )


class _FakeVisionServer:
    """Magnitude/Ollama 를 흉내 내는 로컬 HTTP 서버 (표준 라이브러리만)."""

    def __init__(self, models, reply="화면에 버튼이 있다.", fail_chat=False):
        import http.server
        import json as _json
        import threading

        outer = self
        self.requests = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _send(self, code, payload):
                body = _json.dumps(payload).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                if self.path == "/inference/v1/models":
                    self._send(200, {"object": "list", "data": models})
                else:
                    self._send(404, {})

            def do_POST(self):
                length = int(self.headers.get("Content-Length", 0))
                body = _json.loads(self.rfile.read(length))
                outer.requests.append((self.path, body))
                if self.path == "/inference/v1/chat/completions":
                    if fail_chat:
                        self._send(500, {"error": {"message": "boom"}})
                    else:
                        self._send(200, {"choices": [{"message": {"content": "<think>x</think>" + reply}}]})
                elif self.path == "/api/generate":
                    self._send(200, {"response": "올라마 설명"})
                else:
                    self._send(404, {})

        self.httpd = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


VISION_MODEL = {
    "id": "qwen4-35b-a3b:gguf:iq3",
    "architecture": {"input_modalities": ["text", "image"]},
    "reasoning": {"supported_efforts": ["none", "low", "high"]},
}
TEXT_ONLY_MODEL = {"id": "qwen4-35b-a3b:gguf:q2", "architecture": {"input_modalities": ["text"]}}


class TestDescribeImageBackends(unittest.TestCase):
    def setUp(self):
        self._saved = (converters.MAGNITUDE_URL, converters.OLLAMA_URL, list(converters.VISION_BACKENDS))
        converters._magnitude_model_cache.clear()
        self.tmp = tempfile.TemporaryDirectory()
        self.image = Path(self.tmp.name) / "frame_001.jpg"
        self.image.write_bytes(b"\xff\xd8fakejpeg")

    def tearDown(self):
        converters.MAGNITUDE_URL, converters.OLLAMA_URL, backends = self._saved
        converters.VISION_BACKENDS[:] = backends
        converters._magnitude_model_cache.clear()
        self.tmp.cleanup()

    def _use(self, server):
        converters.MAGNITUDE_URL = server.url
        converters.OLLAMA_URL = server.url
        self.addCleanup(server.close)

    def test_magnitude_picks_vision_variant_and_sends_data_uri(self):
        server = _FakeVisionServer([TEXT_ONLY_MODEL, VISION_MODEL])
        self._use(server)
        self.assertEqual(converters._describe_image(self.image), "화면에 버튼이 있다.")
        path, body = server.requests[0]
        self.assertEqual(path, "/inference/v1/chat/completions")
        self.assertEqual(body["model"], "qwen4-35b-a3b:gguf:iq3")
        self.assertEqual(body["reasoning_effort"], "none")
        image_part = body["messages"][0]["content"][1]
        self.assertTrue(image_part["image_url"]["url"].startswith("data:image/jpeg;base64,"))

    def test_falls_back_to_ollama_when_magnitude_fails(self):
        server = _FakeVisionServer([VISION_MODEL], fail_chat=True)
        self._use(server)
        self.assertEqual(converters._describe_image(self.image), "올라마 설명")
        self.assertEqual([p for p, _ in server.requests], ["/inference/v1/chat/completions", "/api/generate"])

    def test_no_vision_model_falls_back_and_errors_name_every_backend(self):
        server = _FakeVisionServer([TEXT_ONLY_MODEL])
        self._use(server)
        converters.VISION_BACKENDS[:] = ["magnitude"]
        with self.assertRaises(RuntimeError) as ctx:
            converters._describe_image(self.image)
        self.assertIn("magnitude", str(ctx.exception))
        self.assertIn("pull", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
