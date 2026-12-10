import { Stack } from "expo-router";

export default function AuthLayout() {
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: "#EFF6FF" },
      }}
    >
      <Stack.Screen name="get-started" />
      <Stack.Screen name="email" />
      <Stack.Screen name="reset-password" />
    </Stack>
  );
}
