import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { describe, expect, it, vi } from "vitest";
import { imInviteReturnPath, planImInvite } from "../utils/imInviteEntry.uts";

const source = readFileSync("subpackages/pages/im-invite/im-invite.uvue", "utf8")
  .split('<script setup lang="uts">')[1].split("</script>")[0];
const ok = (data: unknown) => ({ code: "0000", data });
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
const route = "/subpackages/pages/im-invite/im-invite";

function setup(options: { app?: boolean; token?: string; search?: string; outer?: string; embedded?: boolean } = {}) {
  const script = source
    .replace(/\/\/ #ifdef APP\n([\s\S]*?)\/\/ #endif/g, (_, body) => options.app ? body : "")
    .replace(/\/\/ #ifdef H5 \|\| WEB\n([\s\S]*?)\/\/ #endif/g, (_, body) => options.app ? "" : body)
    .replace(/^import .+;\s*$/gm, "");
  const detail = vi.fn().mockResolvedValue(ok({ convId: "9007199254740993", convType: 2, name: "群 & 交流", avatar: "/a.png?x=1&y=2" }));
  const p2p = vi.fn().mockResolvedValue(ok({ convId: "9007199254740993", convType: 1 }));
  const agent = vi.fn().mockResolvedValue(ok({ convId: "9007199254740993", convType: 1 }));
  const enter = vi.fn().mockResolvedValue(ok({ convId: "9007199254740993", convType: 4 }));
  const redirect = vi.fn(); const login = vi.fn(); const native = vi.fn().mockReturnValue(true);
  const sdk = vi.fn().mockResolvedValue(true);
  const scope = { stamp: "first-session", origin: "https://fixture.example", token: options.token ?? "fixture-token" };
  const clear = vi.fn(() => { scope.stamp = "cleared"; });
  let load: (params: object) => void = () => {}; let unload: () => void = () => {};
  const page = runInNewContext(transformSync(script + "\n({continueInvite,state,errorText});", {loader:"ts"}).code, {
    Error,
    ref: <T>(value: T) => ({value}), computed: (getter: () => unknown) => ({get value(){return getter()}}),
    onLoad: (callback: typeof load) => { load = callback; }, onUnload: (callback: typeof unload) => { unload = callback; },
    apiImConvDetail: detail, apiImCreateP2pConversation: p2p, apiImCreateAgentConversation: agent, apiImSpaceEnter: enter,
    apiResCode: (response: any) => response?.code, apiResData: (response: any) => response?.data,
    apiResMessage: (response: any) => response?.message ?? "",
    SUCCESS_CODE:"0000",USER_NO_LOGIN:"4010",REDIRECT_LOGIN:"4011",IM_TOKEN_INVALID:"IM_10401",IM_AUTH_REDIRECT:"IM_10402",
    ACCESS_TOKEN:"ACCESS_TOKEN",getImSessionStamp:()=>scope.stamp,getApiBaseUrl:()=>scope.origin,clearStoragePreservingApiBaseUrl:clear,
    AUTH_TRACE_IM_10401:"auth.exit.im_10401",AUTH_TRACE_IM_10402:"auth.exit.im_10402",AUTH_TRACE_SERVER_4010:"auth.exit.server_4010",AUTH_TRACE_SERVER_4011:"auth.exit.server_4011",trackAuthLifecycle:vi.fn(),
    redirectToLoginOnce:login,LOGIN_PAGE_PATH:"/subpackages/pages/login/login",imInviteReturnPath,planImInvite,
    useI18n:()=>({t:(key:string)=>key}),emptyI18nParams:()=>({}),isNativeAppWebView:()=>options.embedded??false,
    ensureAppWebViewNavigationReady:sdk,navigateViaWebViewSdk:native,
    window:{location:{hash:"#"+route+(options.search??""),search:options.outer??""}},
    uni:{getStorageSync:()=>scope.token,setStorageSync:(_key:string,value:string)=>{scope.token=value},redirectTo:redirect},
  });
  return {...page,detail,p2p,agent,enter,redirect,login,native,sdk,scope,clear,load,unload,apis:[detail,p2p,agent,enter]};
}

describe("真实 IM 承接页脚本", () => {
  it.each([false,true])("H5 / APP=%s 详情鉴权后进入精确会话，保留 convType 和编码", async app => {
    const p=setup({app});p.load({convId:"9007199254740993"});await settle();
    expect(p.detail).toHaveBeenCalledExactlyOnceWith("9007199254740993",route+"?convId=9007199254740993",true,true);
    expect(p.redirect.mock.calls[0][0].url).toBe("/pages/message/chat?convId=9007199254740993&convType=2&name=%E7%BE%A4%20%26%20%E4%BA%A4%E6%B5%81&avatar=%2Fa.png%3Fx%3D1%26y%3D2");
  });
  it("PC 独立锚点元数据不污染会话 ID，登录回跳仍保留原编码",async()=>{
    const search="?convId=9007199254740993&__imEntryHash=%23pane%3Fx%3D1%26y%3D2";
    const p=setup({search});p.load({});await settle();
    expect(p.detail).toHaveBeenCalledExactlyOnceWith("9007199254740993",route+search,true,true);
    expect(p.redirect.mock.calls[0][0].url).toContain("convId=9007199254740993&convType=2");
    p.detail.mockResolvedValue({code:"4010",data:null});await p.continueInvite();
    expect(p.login).toHaveBeenCalledExactlyOnceWith("/subpackages/pages/login/login",route+search);
  });
  it.each(["4010","4011","IM_10401","IM_10402"])("当前会话的%s 才清理旧登录并保留完整回跳",async code=>{
    const p=setup({search:"?convId=7&opaque=a%2525#pane",outer:"?tracking=keep%26value"});
    p.detail.mockResolvedValue({code,data:null,message:"/login?local=1&redirect=%2Fm%2F"});p.load({convId:"999"});await settle();
    expect(p.state.value).toBe("auth");expect(p.clear).toHaveBeenCalledOnce();
    expect(p.login).toHaveBeenCalledExactlyOnceWith("/subpackages/pages/login/login?local=1&redirect=%2Fm%2F",route+"?convId=7&opaque=a%2525&tracking=keep%26value");
    expect(p.redirect).not.toHaveBeenCalled();
  });
  it("原生匿名回登录，不请求 API",async()=>{
    const p=setup({app:true,token:""});p.load({spaceId:"42"});await settle();
    expect(p.login).toHaveBeenCalledExactlyOnceWith("/subpackages/pages/login/login",route+"?spaceId=42");for(const api of p.apis)expect(api).not.toHaveBeenCalled();
  });
});

it("下游加群表单接受 PC 的1~19位短群号，拒绝超长",()=>{
  const join=readFileSync("subpackages/pages/im-join-group/im-join-group.uvue","utf8");
  const start=join.indexOf("function isGroupNoValid(");const end=join.indexOf("\n  /**",start);
  const validate=runInNewContext(transformSync(join.slice(start,end)+"\nisGroupNoValid;",{loader:"ts"}).code);
  expect(validate("1")).toBe(true);expect(validate("001")).toBe(true);expect(validate("1234567890123456789")).toBe(true);expect(validate("12345678901234567890")).toBe(false);
});
