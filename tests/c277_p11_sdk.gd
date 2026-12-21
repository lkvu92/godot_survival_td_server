extends SceneTree

func _initialize() -> void:
    call_deferred("_run")

func _run() -> void:
    var input := OS.get_cmdline_user_args()[0]
    var cfg: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(input))
    var sdk = root.get_node("Nakama")
    var session = NakamaClient.restore_session(cfg.token)
    var results := []
    for step in cfg.steps:
        var client = sdk.create_client(cfg.key,"127.0.0.1",int(step.port),"http",6)
        var reply = await client.rpc_async(session,step.rpc,JSON.stringify(step.payload))
        if reply.is_exception():
            if not step.get("drop",false):
                printerr("unexpected failure in ",step.rpc)
                quit(1)
                return
            results.append({"lost":true})
        else:
            results.append(JSON.parse_string(reply.payload))
    var f = FileAccess.open(input+".out",FileAccess.WRITE)
    f.store_string(JSON.stringify(results))
    f.close()
    quit(0)
