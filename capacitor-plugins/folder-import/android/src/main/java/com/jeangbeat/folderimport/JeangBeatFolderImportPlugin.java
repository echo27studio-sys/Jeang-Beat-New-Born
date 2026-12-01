package com.jeangbeat.folderimport;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "JeangBeatFolderImport")
public class JeangBeatFolderImportPlugin extends Plugin {
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private static final int MAX_DEPTH = 32;
    private static final int MAX_AUDIO_FILES = 5000;
    private static final long MAX_FILE_BYTES = 128L * 1024L * 1024L;

    @PluginMethod
    public void pickFolder(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        intent.addFlags(Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        startActivityForResult(call, intent, "folderPickerResult");
    }

    @ActivityCallback
    private void folderPickerResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject canceled = new JSObject();
            canceled.put("canceled", true);
            canceled.put("files", new JSArray());
            call.resolve(canceled);
            return;
        }

        Uri treeUri = result.getData().getData();
        try {
            int flags = result.getData().getFlags() &
                (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            getContext().getContentResolver().takePersistableUriPermission(treeUri, flags);
        } catch (SecurityException ignored) {
            // The active picker grant remains usable for this import session.
        }

        IO.execute(() -> {
            try {
                String rootId = DocumentsContract.getTreeDocumentId(treeUri);
                Uri rootDoc = DocumentsContract.buildDocumentUriUsingTree(treeUri, rootId);
                String rootName = queryDisplayName(rootDoc, "Sound Pack");
                List<JSObject> entries = new ArrayList<>();
                listChildren(treeUri, rootId, rootName, 0, entries);

                JSArray files = new JSArray();
                for (JSObject item : entries) files.put(item);
                JSObject response = new JSObject();
                response.put("canceled", false);
                response.put("folderName", rootName);
                response.put("files", files);
                call.resolve(response);
            } catch (Exception error) {
                call.reject("Could not read the selected sound folder", error);
            }
        });
    }

    @PluginMethod
    public void readFile(PluginCall call) {
        String rawUri = call.getString("uri");
        if (rawUri == null || rawUri.isEmpty()) {
            call.reject("A document URI is required");
            return;
        }
        IO.execute(() -> {
            try (InputStream input = getContext().getContentResolver().openInputStream(Uri.parse(rawUri));
                 ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                if (input == null) throw new IllegalStateException("The selected document is no longer available");
                byte[] buffer = new byte[64 * 1024];
                long total = 0;
                int count;
                while ((count = input.read(buffer)) != -1) {
                    total += count;
                    if (total > MAX_FILE_BYTES) throw new IllegalArgumentException("Audio file exceeds 128 MB");
                    output.write(buffer, 0, count);
                }
                JSObject response = new JSObject();
                response.put("data", Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP));
                call.resolve(response);
            } catch (Exception error) {
                call.reject("Could not read selected audio file", error);
            }
        });
    }

    private void listChildren(Uri treeUri, String parentId, String relativeFolder, int depth, List<JSObject> entries) throws Exception {
        if (depth > MAX_DEPTH || entries.size() >= MAX_AUDIO_FILES) return;
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentId);
        String[] projection = {
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE
        };

        try (Cursor cursor = getContext().getContentResolver().query(childrenUri, projection, null, null, null)) {
            if (cursor == null) return;
            int idColumn = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID);
            int nameColumn = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
            int mimeColumn = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);
            int sizeColumn = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE);
            while (cursor.moveToNext() && entries.size() < MAX_AUDIO_FILES) {
                String id = cursor.getString(idColumn);
                String name = nameColumn >= 0 ? cursor.getString(nameColumn) : "";
                String mime = mimeColumn >= 0 ? cursor.getString(mimeColumn) : "application/octet-stream";
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    listChildren(treeUri, id, relativeFolder + "/" + name, depth + 1, entries);
                } else {
                    JSObject file = new JSObject();
                    file.put("name", name);
                    file.put("uri", DocumentsContract.buildDocumentUriUsingTree(treeUri, id).toString());
                    file.put("relativePath", relativeFolder + "/" + name);
                    file.put("mimeType", mime);
                    file.put("size", sizeColumn >= 0 && !cursor.isNull(sizeColumn) ? cursor.getLong(sizeColumn) : 0L);
                    entries.add(file);
                }
            }
        }
    }

    private String queryDisplayName(Uri documentUri, String fallback) {
        String[] projection = { DocumentsContract.Document.COLUMN_DISPLAY_NAME };
        try (Cursor cursor = getContext().getContentResolver().query(documentUri, projection, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int column = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
                if (column >= 0 && !cursor.isNull(column)) return cursor.getString(column);
            }
        } catch (Exception ignored) {
            // Use the safe display fallback when a provider omits root metadata.
        }
        return fallback;
    }
}
