// Built ahead of time; no compilation, shell or downloads on the credential path.
// ZMC1 and ZMC2 address disjoint, fixed synthetic and local product namespaces.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal static class CredentialHelper {
    private const string Prefix = "zotero-mcp-synthetic-f4e9ddf1-";
    private const string Failure = "{\"version\":1,\"error\":\"CREDENTIAL_STORE_FAILED\"}";

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Credential {
        public UInt32 Flags, Type;
        public string TargetName, Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public UInt32 BlobSize;
        public IntPtr Blob;
        public UInt32 Persist, AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias, UserName;
    }
    [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool Write(ref Credential credential, UInt32 flags);
    [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool Read(string target, UInt32 type, UInt32 flags, out IntPtr credential);
    [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool Delete(string target, UInt32 type, UInt32 flags);
    [DllImport("advapi32.dll")] private static extern void CredFree(IntPtr credential);

    private static bool Hex(byte value) { return value >= 48 && value <= 57 || value >= 97 && value <= 102; }
    private static void Require(bool condition) { if (!condition) throw new InvalidOperationException(); }

    private static void Put(string target, string account, byte[] request, int offset) {
        IntPtr blob = Marshal.AllocHGlobal(64);
        try {
            Marshal.Copy(request, offset, blob, 64);
            var credential = new Credential { Type = 1, TargetName = target,
                Comment = "Zotero MCP client credential", BlobSize = 64,
                Blob = blob, Persist = 2, UserName = account };
            Require(Write(ref credential, 0));
        } finally {
            for (int i = 0; i < 64; i++) Marshal.WriteByte(blob, i, 0);
            Marshal.FreeHGlobal(blob);
        }
    }

    private static string Get(string target, bool includeSecret) {
        IntPtr pointer;
        if (!Read(target, 1, 0, out pointer)) {
            Require(Marshal.GetLastWin32Error() == 1168);
            return "{\"ok\":true,\"found\":false}";
        }
        try {
            var credential = (Credential)Marshal.PtrToStructure(pointer, typeof(Credential));
            Require(credential.Type == 1 && credential.Persist == 2 && credential.BlobSize == 64 && credential.Blob != IntPtr.Zero);
            string value = "";
            if (includeSecret) {
                var bytes = new byte[64];
                try {
                    Marshal.Copy(credential.Blob, bytes, 0, bytes.Length);
                    foreach (byte current in bytes) Require(Hex(current));
                    // Only validated ASCII hex can enter JSON; no general JSON string interpolation.
                    value = ",\"value\":\"" + Encoding.ASCII.GetString(bytes) + "\"";
                } finally { Array.Clear(bytes, 0, bytes.Length); }
            }
            return "{\"ok\":true,\"found\":true,\"persistence\":2,\"type\":1" + value + "}";
        } finally { CredFree(pointer); }
    }

    private static string Remove(string target) {
        bool deleted = Delete(target, 1, 0);
        if (!deleted) Require(Marshal.GetLastWin32Error() == 1168);
        return "{\"ok\":true,\"deleted\":" + (deleted ? "true" : "false") + "}";
    }

    private static int Main(string[] args) {
        // ZMC1 | op:1 | entryLength:1 | namespace suffix:32 ASCII hex |
        // entry:1..40 ASCII | put value:64 ASCII hex; exactly one frame then EOF.
        // 142-byte maximum plus one sentinel rejects oversized input before any Win32 call.
        var request = new byte[143];
        try {
            Require(args.Length == 0 && Environment.OSVersion.Platform == PlatformID.Win32NT);
            int count = 0;
            using (Stream input = Console.OpenStandardInput()) {
                while (count < request.Length) {
                    int read = input.Read(request, count, request.Length - count);
                    if (read == 0) break;
                    count += read;
                }
            }
            Require(count >= 39 && count <= 142);
            Require(request[0] == 90 && request[1] == 77 && request[2] == 67 && (request[3] == 49 || request[3] == 50));
            int operation = request[4], length = request[5];
            Require(operation >= 1 && operation <= 4 && length >= 1 && length <= 40);
            Require(count == 38 + length + (operation == 1 ? 64 : 0));
            for (int i = 6; i < 38; i++) Require(Hex(request[i]));
            for (int i = 38; i < 38 + length; i++) {
                byte current = request[i];
                Require(current >= 97 && current <= 122 || current >= 48 && current <= 57 || current == 45);
            }
            if (operation == 1) for (int i = 38 + length; i < count; i++) Require(Hex(request[i]));
            string entry = Encoding.ASCII.GetString(request, 38, length);
            string target = (request[3] == 50 ? "zotero-mcp-server-wangshang-one-" : Prefix) + Encoding.ASCII.GetString(request, 6, 32) + ":" + entry;
            string result;
            if (operation == 1) { Put(target, entry, request, 38 + length); result = Get(target, false); }
            else if (operation == 3) result = Remove(target);
            else result = Get(target, operation == 2);
            Console.Out.Write("{\"version\":1,\"result\":" + result + "}");
            return 0;
        } catch {
            // Never expose exception text, paths, requests or secret values.
            Console.Out.Write(Failure);
            return 1;
        } finally { Array.Clear(request, 0, request.Length); }
    }
}
