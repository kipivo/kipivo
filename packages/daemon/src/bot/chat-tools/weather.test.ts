import assert from "node:assert/strict";
import test from "node:test";
import { testTools } from "./test-helpers.js";

test("get_weather resolves city geocoding and forecast via Open-Meteo", async () => {
  const urls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("geocoding-api.open-meteo.com")) {
      return Response.json({
        results: [
          {
            name: "北京",
            admin1: "北京市",
            country: "中国",
            latitude: 39.9075,
            longitude: 116.39723,
            timezone: "Asia/Shanghai",
          },
        ],
      });
    }
    return Response.json({
      timezone: "Asia/Shanghai",
      current: {
        time: "2026-12-14T08:30",
        temperature_2m: -1.5,
        apparent_temperature: -5.2,
        relative_humidity_2m: 38,
        precipitation: 0,
        weather_code: 0,
        wind_speed_10m: 12.4,
      },
      daily: {
        time: ["2026-12-14", "2026-12-15"],
        weather_code: [0, 2],
        temperature_2m_min: [-6, -5],
        temperature_2m_max: [4, 5],
        precipitation_probability_max: [0, 10],
      },
    });
  };
  const { invoke, ask } = testTools({ fetchImpl, locale: "zh-CN" });
  const result = await invoke("get_weather", { location: "北京", days: 2 });
  assert.equal(result.isError, undefined);
  assert.equal(urls.length, 2);
  const data = JSON.parse(result.text);
  assert.equal(data.ok, true);
  assert.equal(data.location.name, "北京");
  assert.equal(data.current.code, 0);
  assert.equal(data.current.temperatureC, -1.5);
  assert.equal(data.daily.length, 2);
  assert.equal(data.daily[1].code, 2);
  const answer = await ask("/weather 北京");
  assert.match(answer ?? "", /北京天气/);
  assert.match(answer ?? "", /晴 · -1.5 °C/);
  assert.match(answer ?? "", /Open-Meteo/);
  assert.equal(new URL(urls.at(-2)!).searchParams.get("name"), "北京");
});

test("ordinary language, quoted, negated and multi-location queries never perform a shortcut lookup", async () => {
  let calls = 0;
  const { ask } = testTools({
    fetchImpl: async () => {
      calls++;
      return Response.error();
    },
  });
  for (const q of [
    "看下道县的天气",
    "帮我看看道县的天气",
    "帮我瞅瞅道县的天气",
    "麻烦看一眼道县的天气",
    "看下花园区的天气",
    "道县和长沙的天气",
    "帮我看下湖南省永州市道县的天气",
    "What's the weather in Dao County?",
    "¿Qué tiempo hace en Madrid?",
    "كيف هو الطقس في داو؟",
    "不要查北京天气",
    "检查项目里的天气代码",
    "你能解释天气 API 吗",
    "现在几点了？ 不要联网",
    "/weather Madrid do not use the internet",
    "/weather 北京 不要联网",
    "/weather New York and Paris",
    "不联网查道县的天气",
    "No busques el tiempo en Madrid.",
    "لا تبحث عن طقس القاهرة",
    "翻译 /weather 北京",
    "/weather 北京\n不要联网",
    "‘/weather Madrid’",
    "If I asked about rain, would you check?",
  ])
    assert.equal(await ask(q), undefined, q);
  assert.equal(calls, 0);
});

test("geocoding falls back on exact administrative names, never unrelated or fuzzy hits", async () => {
  const urls: URL[] = [];
  const { ask, invoke } = testTools({
    locale: "zh-CN",
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      urls.push(url);
      if (url.hostname === "geocoding-api.open-meteo.com")
        return Response.json({ results: [{ name: "到贤", latitude: 34, longitude: 109 }] });
      if (url.hostname === "photon.komoot.io")
        return Response.json({
          features: [
            {
              properties: { type: "house", osm_key: "building", name: "道县" },
              geometry: { type: "Point", coordinates: [115, 23] },
            },
            {
              properties: {
                type: "county",
                osm_key: "place",
                name: "道县",
                state: "湖南省",
                country: "中国",
              },
              geometry: { type: "Point", coordinates: [111.6, 25.47] },
            },
          ],
        });
      return Response.json({ current: { temperature_2m: 18, weather_code: 0 } });
    },
  });
  assert.match((await ask("/weather 道县")) ?? "", /道县.*湖南省[\s\S]*OpenStreetMap/);
  assert.equal(urls[0]?.searchParams.get("name"), "道县");
  assert.equal(urls[1]?.searchParams.get("q"), "道县");
  assert.equal(urls[2]?.searchParams.get("latitude"), "25.47");
  const missing = await invoke("get_weather", { location: "下花园区" });
  assert.equal(JSON.parse(missing.text).status, "not_found");
  assert.equal(urls[3]?.searchParams.get("name"), "下花园区");
  assert.equal(await ask("/weather 下花园区"), undefined);
  assert.equal(
    JSON.parse((await invoke("get_weather", { location: "陕西省道县" })).text).status,
    "not_found",
  );
  const partial = JSON.parse((await invoke("get_weather", { location: "湖南省长沙市道县" })).text);
  assert.equal(partial.status, "ambiguous");
  assert.deepEqual(partial.candidates, ["道县, 湖南省, 中国"]);
  assert.equal(urls.filter((url) => url.hostname === "api.open-meteo.com").length, 1);
});

test("ambiguous places require a choice before a forecast, a region can resolve them", async () => {
  let forecasts = 0;
  const { ask, invoke } = testTools({
    locale: "zh-CN",
    fetchImpl: async (input) => {
      if (String(input).includes("geocoding-api"))
        return Response.json({
          results: [
            { name: "朝阳区", admin1: "北京市", latitude: 39.92, longitude: 116.44 },
            { name: "朝阳区", admin1: "吉林省", latitude: 43.8, longitude: 125.3 },
          ],
        });
      forecasts++;
      return Response.json({ current: { temperature_2m: 10 } });
    },
  });
  const result = JSON.parse((await invoke("get_weather", { location: "朝阳区" })).text);
  assert.equal(result.status, "ambiguous");
  assert.deepEqual(result.candidates, ["朝阳区, 北京市", "朝阳区, 吉林省"]);
  assert.match((await ask("/weather 朝阳区")) ?? "", /请确认/);
  assert.equal(forecasts, 0);
  assert.equal(
    JSON.parse((await invoke("get_weather", { location: "北京市朝阳区" })).text).location.admin1,
    "北京市",
  );
  assert.equal(forecasts, 1);
});

test("service failures are distinct from missing locations and cancellation propagates", async () => {
  const { ask, answerShortcut } = testTools({
    locale: "zh-CN",
    fetchImpl: async () => new Response(null, { status: 503 }),
  });
  const outcome = await answerShortcut("/weather 北京", AbortSignal.timeout(2000));
  assert.equal(outcome.kind, "service_error");
  assert.match("answer" in outcome ? outcome.answer : "", /服务暂时不可用/);
  await assert.rejects(ask("/weather 北京", AbortSignal.abort()), { name: "AbortError" });
});

test("malformed forecast fields do not enter the local or model answer", async () => {
  const { ask, invoke } = testTools({
    fetchImpl: async (input) =>
      String(input).includes("geocoding-api")
        ? Response.json({ results: [{ name: "Madrid", latitude: 40.41, longitude: -3.7 }] })
        : Response.json({ current: { temperature_2m: 15, time: "untrusted text" } }),
  });
  assert.match((await ask("/weather Madrid")) ?? "", /unavailable/);
  const result = await invoke("get_weather", { location: "Madrid" });
  assert.equal(result.isError, true);
  assert.doesNotMatch(result.text, /untrusted text/);
});

test("preserve the original script and administrative qualifiers when matching names", async () => {
  const requested: string[] = [];
  const { invoke } = testTools({
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname === "geocoding-api.open-meteo.com") {
        requested.push(url.searchParams.get("name")!);
        return Response.json({
          results: [
            { name: "道县", admin1: "湖南省", admin2: "永州市", latitude: 25.47, longitude: 111.6 },
            {
              name: "朝阳区",
              admin1: "吉林省",
              admin2: "长春市",
              latitude: 43.8,
              longitude: 125.3,
            },
          ],
        });
      }
      if (url.hostname === "photon.komoot.io") return Response.json({ features: [] });
      return Response.json({ current: { temperature_2m: 12 } });
    },
  });
  const read = async (location: string) =>
    JSON.parse((await invoke("get_weather", { location })).text);
  assert.equal((await read("湖南省永州市道縣")).location.admin2, "永州市");
  assert.equal((await read("吉林市朝阳区")).status, "not_found");
  assert.deepEqual(requested, ["道縣", "朝阳区"]);
});
