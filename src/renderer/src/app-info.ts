/**
 * 应用元信息（v0.5①）：状态栏与 About 弹窗共用的事实源。
 * APP_VERSION 与 package.json version 保持同步（about.test.tsx 自动校验一致性）。
 */
export const APP_VERSION = '2.6.2'

/**
 * 构建日期：electron.vite.config.ts renderer define 注入（ISO 字符串）。
 * vitest 不走该 define → typeof 守卫回退空串（jsdom 测试只断言版本号）。
 */
export const BUILD_DATE: string = typeof __BUILD_DATE__ !== 'undefined' ? __BUILD_DATE__ : ''
