// app.json を静的な原本とし、ここで updates / runtimeVersion を足す。
// 関数で受けた config を使わないと、expo-doctor が「app.json の値を使っていない」と判定する。
module.exports = ({ config }) => ({
  ...config,
  updates: {
    url: "https://u.expo.dev/d123c26f-8ad7-4505-b6f2-11d82a741b99",
  },
  runtimeVersion: {
    policy: "appVersion",
  },
  extra: {
    ...config.extra,
    eas: {
      projectId: config.extra?.eas?.projectId || "",
    },
  },
});
