# Amazon Bedrock chat

Blinko supports [Converse and ConverseStream](https://docs.aws.amazon.com/bedrock/latest/userguide/conversation-inference.html)
on the regional Bedrock Runtime endpoint. The server signs requests with
AWS credentials. A browser or desktop client only needs the region and model ID.

## Enable access on the server

Bedrock is disabled by default. Enabling it lets Blinko use one AWS identity
for chat and other tasks that share the main chat model. This includes
requests from users of a shared installation. Choose an identity limited to
the models and regions you intend to share.

Set `BLINKO_BEDROCK_ENABLED=true`, `AWS_ACCESS_KEY_ID` and
`AWS_SECRET_ACCESS_KEY` in the server process environment. For temporary
credentials, also set `AWS_SESSION_TOKEN`. Set all values from the same
session and restart the server when replacing expired credentials.
Blinko reads these variables directly. It does not open AWS profiles or
use a Bedrock bearer token for this provider.

With Docker Compose, use a local override to pass the environment into
the existing service. Supply the credential values through your deployment's
secret management. Leave `AWS_SESSION_TOKEN` unset for long-lived credentials.

```yaml
services:
  blinko-website:
    environment:
      BLINKO_BEDROCK_ENABLED: "true"
      AWS_ACCESS_KEY_ID: ${AWS_ACCESS_KEY_ID}
      AWS_SECRET_ACCESS_KEY: ${AWS_SECRET_ACCESS_KEY}
      AWS_SESSION_TOKEN: ${AWS_SESSION_TOKEN:-}
```

Allow `bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream` for
the intended models. [Cross-region inference](https://docs.aws.amazon.com/bedrock/latest/userguide/cross-region-inference.html)
can route content outside the source region and requires access to the
profile and destination models.

## Add a model

1. As a super administrator, open **AI Providers & Models** and add **Amazon Bedrock**.
   Enter the source region, for example `us-east-1`. Save the provider.
2. Add a model by entering its display name and exact model or inference
   profile ID, for example `us.amazon.nova-lite-v1:0`.
   **Obtain model list** also works when the server has
   `bedrock:ListFoundationModels` and `bedrock:ListInferenceProfiles`.
   The list shows active streaming text candidates. It cannot verify
   invocation access or model-specific support for tools and images.
3. Enable **Tools** or **Vision** only for compatible models. **Test connection**
   sends a billable, non-streaming request with a 64-token output cap.
4. Save the model, choose it under **Main Chat Model** and send a short
   message in chat. Normal chat and background AI tasks incur model usage charges.

If you change regions during discovery, refresh the model list again.
Blinko discards the old result. Only chat models can be saved under
Bedrock. A truncated or filtered reply fails the connection test.
For tool turns, Blinko waits for a complete reply and checks the tool
names, identifiers and arguments before passing any calls to the agent.

The provider uses Blinko's existing network proxy settings. AWS credentials
are kept out of the provider record. Embeddings, reranking, audio and image
generation retain their separate model settings.
