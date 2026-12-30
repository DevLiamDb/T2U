/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
using System.IO;
using System.IO.Compression;

namespace Three2Unity.Editor
{
    /// <summary>A `.t2u` file is a .zip of the folder that `three2unity export --folder` writes.</summary>
    internal static class T2UBundleFile
    {
        private const long MaxBytes = uint.MaxValue;

        public static void Open(string file, string folder)
        {
            Directory.CreateDirectory(folder);
            long left = MaxBytes;
            using var stream = File.OpenRead(file);
            using var zip = OpenZip(stream, file);
            foreach (var entry in zip.Entries)
            {
                if (entry.FullName.EndsWith("/")) continue;
                string target = T2UMapImporter.ResolveContainedPath(folder, entry.FullName);
                if (target == null || File.Exists(target)) throw new InvalidDataException($"{file} holds a file with an unsafe name: '{entry.FullName}'");
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                using var from = entry.Open();
                using var to = File.Create(target);
                left = Copy(from, to, left, file);
            }
        }

        private static ZipArchive OpenZip(Stream stream, string file)
        {
            try { return new ZipArchive(stream, ZipArchiveMode.Read); }
            catch (InvalidDataException) { throw new InvalidDataException($"{file} is not a complete .t2u file. Export the page again."); }
        }

        // The size an entry announces can be a lie: count what comes out
        private static long Copy(Stream from, Stream to, long left, string file)
        {
            var buffer = new byte[1 << 16];
            for (int read; (read = from.Read(buffer, 0, buffer.Length)) > 0;)
            {
                if ((left -= read) < 0) throw new InvalidDataException($"{file} is too large once open (4 GB at most)");
                to.Write(buffer, 0, read);
            }
            return left;
        }
    }
}
