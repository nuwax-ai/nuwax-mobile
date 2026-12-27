import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("本地 iOS 宿主保留已有白名单并合并 manifest 中的地图协议", () => {
  const script = `
import json, sys
sys.path.insert(0, 'scripts/packaging/ios')
from ios_url_schemes import merge_query_schemes
info = {'LSApplicationQueriesSchemes': ['weixin', 'iosamap']}
manifest = {'app-ios': {'urlschemewhitelist': ['iosamap', 'baidumap', 'qqmap']}}
merge_query_schemes(info, manifest)
print(json.dumps(info['LSApplicationQueriesSchemes']))
`;
  const schemes = JSON.parse(execFileSync(/* @test-inputs scripts/packaging/ios/ios_url_schemes.py */ "python3", ["-c", script], { encoding: "utf8" }));
  expect(schemes).toEqual(["weixin", "iosamap", "baidumap", "qqmap"]);
});
