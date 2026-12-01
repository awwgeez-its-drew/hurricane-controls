#!/usr/bin/env bash
# Compiles and runs the plain-JDK tests for the Android app's pure-Java logic.
# Needs only a JDK and network access to Maven Central (for org.json, which Android provides itself).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
jar="$work/json.jar"
curl -fsSL -o "$jar" https://repo.maven.apache.org/maven2/org/json/json/20240303/json-20240303.jar
src="$here/../android/app/src/main/java"
javac -Xlint:all -cp "$jar" -d "$work/out" -sourcepath "$src" "$here/com/hurricanecontrols/dashboard/NtfyProtocolTest.java"
java -cp "$work/out:$jar" com.hurricanecontrols.dashboard.NtfyProtocolTest
